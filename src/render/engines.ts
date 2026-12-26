import fs from "node:fs";
import path from "node:path";
import { ServerConfig } from "../config.js";
import { VideoEngine, WorkspaceManifest } from "../types.js";

export interface ScaffoldOptions {
  engine: VideoEngine;
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  overwrite?: boolean;
}

export interface ScaffoldResult {
  engine: VideoEngine;
  videoDir: string;
  createdFiles: string[];
  notes: string;
}

export function resolveDimensions(
  aspectRatio?: string,
  width?: number,
  height?: number
): { width: number; height: number } {
  if (width && height) return { width, height };
  switch (aspectRatio) {
    case "9:16":
      return { width: 1080, height: 1920 };
    case "1:1":
      return { width: 1080, height: 1080 };
    case "4:5":
      return { width: 1080, height: 1350 };
    case "16:9":
    default:
      return { width: 1920, height: 1080 };
  }
}

function writeIfAllowed(filePath: string, content: string, overwrite: boolean): boolean {
  if (fs.existsSync(filePath) && !overwrite) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  return true;
}

/**
 * Generates a self-contained HTML + deterministic headless-Chrome/Playwright + FFmpeg renderer script.
 * Works cleanly with HTML/CSS/GSAP/Canvas video skills without external framework lock-in.
 */
function buildHtmlPlaywrightRenderScript(): string {
  return `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const entryFile = path.resolve(getArg("--entry", "index.html"));
const outputPath = path.resolve(getArg("--output", "out.mp4"));
const width = Number(getArg("--width", "1920"));
const height = Number(getArg("--height", "1080"));
const fps = Number(getArg("--fps", "30"));
const durationSec = Number(getArg("--duration", "10"));
const ffmpegBin = process.env.FFMPEG_BIN || "ffmpeg";
const workspaceRoot = path.resolve(path.dirname(entryFile), "..");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = (req.url || "/").split("?")[0];
      const rel = decodeURIComponent(reqUrl).replace(/^\\/+/, "");
      const candidate = path.resolve(rootDir, rel || "video/index.html");
      if (!candidate.startsWith(rootDir) || !fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(candidate).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(candidate).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function main() {
  const { chromium } = await import("playwright").catch(() => {
    throw new Error("Playwright is required for html-playwright rendering. Install playwright or use the Docker image.");
  });

  const { server, port } = await startStaticServer(workspaceRoot);
  const relEntry = path.relative(workspaceRoot, entryFile).split(path.sep).join("/");
  const pageUrl = \`http://127.0.0.1:\${port}/\${relEntry}\`;

  const executablePath = process.env.CHROMIUM_BIN || undefined;
  const ffmpegThreads = Number(process.env.FFMPEG_THREADS || "2");
  const rendererMaxHeapMb = Number(process.env.CHROMIUM_RENDERER_MAX_HEAP_MB || "512");
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--renderer-process-limit=1",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-sync",
      "--disable-default-apps",
      "--disable-translate",
      "--metrics-recording-only",
      "--no-first-run",
      "--mute-audio",
      "--disable-features=BackForwardCache,Translate,OptimizationHints,MediaRouter",
      \`--js-flags=--max-old-space-size=\${rendererMaxHeapMb}\`,
    ],
  });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const totalFrames = Math.max(1, Math.round(durationSec * fps));

  const ffmpeg = spawn(ffmpegBin, [
    "-y",
    "-threads", String(ffmpegThreads),
    "-f", "image2pipe",
    "-vcodec", "png",
    "-r", String(fps),
    "-i", "pipe:0",
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    "-crf", "18",
    outputPath,
  ], { stdio: ["pipe", "inherit", "inherit"] });

  const ffmpegDone = new Promise((resolve, reject) => {
    ffmpeg.on("error", reject);
    ffmpeg.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(\`ffmpeg exited with code \${code}\`));
    });
  });

  let context;
  let page;
  try {
    context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    page = await context.newPage();
    await page.goto(pageUrl, { waitUntil: "networkidle" });

    for (let frame = 0; frame < totalFrames; frame++) {
      const timeSec = frame / fps;
      await page.evaluate((t) => {
        if (typeof window.__seekTo === "function") {
          window.__seekTo(t);
        } else if (window.gsap && window.gsap.globalTimeline) {
          window.gsap.globalTimeline.pause(t, false);
        }
      }, timeSec);

      const png = await page.screenshot({ type: "png" });
      if (!ffmpeg.stdin.write(png)) {
        await new Promise((r) => ffmpeg.stdin.once("drain", r));
      }
      if (frame % Math.max(1, Math.floor(fps)) === 0) {
        const pct = Math.round(((frame + 1) / totalFrames) * 100);
        console.log(\`[html-playwright] Frame \${frame + 1}/\${totalFrames} (\${pct}%)\`);
      }
    }
    ffmpeg.stdin.end();
    await ffmpegDone;
  } finally {
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    await browser.close();
    server.close();
  }
  console.log(\`[html-playwright] Rendered \${outputPath}\`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;
}

export function scaffoldVideoProject(
  workspace: WorkspaceManifest,
  options: ScaffoldOptions
): ScaffoldResult {
  const { width, height } = resolveDimensions(
    workspace.brief.aspectRatio,
    options.width,
    options.height
  );
  const fps = options.fps ?? 30;
  const durationSec = options.durationSec ?? workspace.brief.targetDurationSec ?? 10;
  const overwrite = options.overwrite ?? false;
  const createdFiles: string[] = [];

  const title = workspace.brief.title || "Product Launch Video";
  const tagline = workspace.brief.tagline || workspace.brief.description || "";
  const primary = workspace.brief.brand?.primaryColor || "#6366f1";
  const bg = workspace.brief.brand?.backgroundColor || "#09090b";
  const text = workspace.brief.brand?.textColor || "#fafafa";

  const add = (relToVideoDir: string, content: string): void => {
    const full = path.join(workspace.videoDir, relToVideoDir);
    if (writeIfAllowed(full, content, overwrite)) {
      createdFiles.push(`video/${relToVideoDir}`);
    }
  };

  if (options.engine === "html-playwright" || options.engine === "hyperframes") {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=${width}, initial-scale=1.0" />
  <title>${title.replace(/</g, "&lt;")}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
      background: ${bg};
      color: ${text};
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .stage {
      position: relative;
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 80px;
      text-align: center;
    }
    .glow {
      position: absolute;
      width: 680px;
      height: 680px;
      border-radius: 50%;
      background: radial-gradient(circle, ${primary}55 0%, transparent 70%);
      filter: blur(40px);
      pointer-events: none;
    }
    h1 {
      position: relative;
      font-size: 96px;
      font-weight: 800;
      letter-spacing: -0.03em;
      line-height: 1.05;
    }
    p {
      position: relative;
      margin-top: 28px;
      font-size: 36px;
      opacity: 0.85;
      max-width: 1200px;
    }
  </style>
</head>
<body>
  <div class="stage" data-duration="${durationSec}" data-fps="${fps}">
    <div class="glow" id="glow"></div>
    <h1 id="title">${title.replace(/</g, "&lt;")}</h1>
    <p id="tagline">${tagline.replace(/</g, "&lt;")}</p>
  </div>
  <script>
    // Deterministic seekable animation entrypoint (used by html-playwright and compatible with HyperFrames)
    window.__seekTo = function (t) {
      const p = Math.min(1, Math.max(0, t / ${durationSec}));
      const titleEl = document.getElementById("title");
      const tagEl = document.getElementById("tagline");
      const glowEl = document.getElementById("glow");

      const enter = Math.min(1, t / 0.8);
      const ease = 1 - Math.pow(1 - enter, 3);
      titleEl.style.opacity = String(ease);
      titleEl.style.transform = \`translateY(\${(1 - ease) * 40}px) scale(\${0.94 + ease * 0.06})\`;

      const tagEnter = Math.min(1, Math.max(0, (t - 0.5) / 0.8));
      const tagEase = 1 - Math.pow(1 - tagEnter, 3);
      tagEl.style.opacity = String(tagEase * 0.85);
      tagEl.style.transform = \`translateY(\${(1 - tagEase) * 24}px)\`;

      glowEl.style.transform = \`scale(\${0.9 + Math.sin(p * Math.PI * 2) * 0.15})\`;
    };
    window.__seekTo(0);
  </script>
</body>
</html>
`;
    add("index.html", html);
    add(
      "video.config.json",
      JSON.stringify(
        {
          engine: options.engine,
          entry: "index.html",
          width,
          height,
          fps,
          durationSec,
          briefPath: "../brief.json",
          assetsDir: "../assets",
        },
        null,
        2
      )
    );
    add("render.mjs", buildHtmlPlaywrightRenderScript());
    return {
      engine: options.engine,
      videoDir: workspace.videoDir,
      createdFiles,
      notes:
        options.engine === "hyperframes"
          ? "Scaffolded HTML composition compatible with HyperFrames (`npx hyperframes render`) and the fallback `render.mjs` renderer. Edit `video/index.html` following your skill's SKILL.md."
          : "Scaffolded deterministic seekable HTML composition (`video/index.html`) and Playwright+FFmpeg renderer (`video/render.mjs`). Reference workspace assets via `../assets/<filename>`.",
    };
  }

  if (options.engine === "remotion") {
    add(
      "package.json",
      JSON.stringify(
        {
          name: `video-${workspace.id}`,
          private: true,
          type: "module",
          scripts: {
            render: "remotion render src/index.ts MainVideo out.mp4",
          },
          dependencies: {
            react: "^19.0.0",
            "react-dom": "^19.0.0",
            remotion: "^4.0.0",
            "@remotion/cli": "^4.0.0",
          },
        },
        null,
        2
      )
    );
    add(
      "src/index.ts",
      `import { registerRoot } from "remotion";\nimport { RemotionRoot } from "./Root";\nregisterRoot(RemotionRoot);\n`
    );
    add(
      "src/Root.tsx",
      `import React from "react";
import { Composition } from "remotion";
import { MainVideo } from "./MainVideo";

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="MainVideo"
      component={MainVideo}
      durationInFrames={${Math.round(durationSec * fps)}}
      fps={${fps}}
      width={${width}}
      height={${height}}
    />
  );
};
`
    );
    add(
      "src/MainVideo.tsx",
      `import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";

export const MainVideo: React.FC = () => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 20], [0, 1], { extrapolateRight: "clamp" });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: ${JSON.stringify(bg)},
        color: ${JSON.stringify(text)},
        justifyContent: "center",
        alignItems: "center",
        fontFamily: "system-ui, sans-serif",
        padding: 80,
        textAlign: "center",
      }}
    >
      <div style={{ opacity }}>
        <h1 style={{ fontSize: 96, margin: 0 }}>${title.replace(/`/g, "\\`")}</h1>
        <p style={{ fontSize: 36, opacity: 0.85 }}>${tagline.replace(/`/g, "\\`")}</p>
      </div>
    </AbsoluteFill>
  );
};
`
    );
    return {
      engine: "remotion",
      videoDir: workspace.videoDir,
      createdFiles,
      notes:
        "Scaffolded Remotion starter project in `video/`. Run `npm install` via `run_workspace_command` (or use pre-cached node_modules in Docker) before calling `start_render_job` with engine `remotion`.",
    };
  }

  // OpenMontage / FFmpeg / Custom
  add(
    "storyboard.json",
    JSON.stringify(
      {
        engine: options.engine,
        title,
        tagline,
        width,
        height,
        fps,
        durationSec,
        assets: workspace.assets.map((a) => `../${a.relativePath}`),
        scenes: [
          {
            id: "intro",
            durationSec,
            headline: title,
            subheadline: tagline,
          },
        ],
      },
      null,
      2
    )
  );

  return {
    engine: options.engine,
    videoDir: workspace.videoDir,
    createdFiles,
    notes: `Scaffolded ${options.engine} starter manifest in video/storyboard.json. Follow the attached skill's SKILL.md to populate scripts and invoke start_render_job.`,
  };
}

export interface RenderCommandSpec {
  bin: string;
  args: string[];
  cwd: string;
  displayCommand: string;
}

export interface BuildRenderCommandOptions {
  engine: VideoEngine;
  entryFile?: string;
  compositionId?: string;
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  customCommand?: string;
  extraArgs?: string[];
}

export function buildRenderCommand(
  config: ServerConfig,
  workspace: WorkspaceManifest,
  options: BuildRenderCommandOptions,
  outputPath: string
): RenderCommandSpec {
  const { width, height } = resolveDimensions(
    workspace.brief.aspectRatio,
    options.width,
    options.height
  );
  const fps = options.fps ?? 30;
  const durationSec = options.durationSec ?? workspace.brief.targetDurationSec ?? 10;
  const extraArgs = options.extraArgs ?? [];

  switch (options.engine) {
    case "hyperframes": {
      const args = [
        "--yes",
        "hyperframes",
        "render",
        ...(options.entryFile ? [options.entryFile] : []),
        "--output",
        outputPath,
        ...extraArgs,
      ];
      return {
        bin: "npx",
        args,
        cwd: workspace.videoDir,
        displayCommand: `npx ${args.join(" ")}`,
      };
    }

    case "remotion": {
      const entry = options.entryFile || "src/index.ts";
      const comp = options.compositionId || "MainVideo";
      const hasConcurrency = extraArgs.some(
        (a) => a === "--concurrency" || a.startsWith("--concurrency=")
      );
      const hasBrowser = extraArgs.some(
        (a) => a === "--browser-executable" || a.startsWith("--browser-executable=")
      );
      const args = [
        "--yes",
        "remotion",
        "render",
        entry,
        comp,
        outputPath,
        ...(!hasConcurrency ? [`--concurrency=${config.remotionConcurrency}`] : []),
        ...(config.chromiumBin && !hasBrowser
          ? [`--browser-executable=${config.chromiumBin}`]
          : []),
        ...extraArgs,
      ];
      return {
        bin: "npx",
        args,
        cwd: workspace.videoDir,
        displayCommand: `npx ${args.join(" ")}`,
      };
    }

    case "html-playwright": {
      const renderScript = path.join(workspace.videoDir, "render.mjs");
      if (!fs.existsSync(renderScript)) {
        fs.writeFileSync(renderScript, buildHtmlPlaywrightRenderScript(), "utf8");
      }
      const entry = options.entryFile || "index.html";
      const args = [
        renderScript,
        "--entry",
        entry,
        "--output",
        outputPath,
        "--width",
        String(width),
        "--height",
        String(height),
        "--fps",
        String(fps),
        "--duration",
        String(durationSec),
        ...extraArgs,
      ];
      return {
        bin: process.execPath,
        args,
        cwd: workspace.videoDir,
        displayCommand: `node render.mjs --entry ${entry} --width ${width} --height ${height} --fps ${fps} --duration ${durationSec}`,
      };
    }

    case "ffmpeg": {
      if (extraArgs.length > 0) {
        const hasThreads = extraArgs.includes("-threads");
        const args = [
          "-y",
          ...extraArgs,
          ...(!hasThreads ? ["-threads", String(config.ffmpegThreads)] : []),
          outputPath,
        ];
        return {
          bin: config.ffmpegBin,
          args,
          cwd: workspace.videoDir,
          displayCommand: `${config.ffmpegBin} ${args.join(" ")}`,
        };
      }
      // Default solid brand-color card test render if no custom ffmpeg filter args were supplied
      const color = (workspace.brief.brand?.backgroundColor || "#09090b").replace("#", "0x");
      const args = [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `color=c=${color}:s=${width}x${height}:d=${durationSec}:r=${fps}`,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-threads",
        String(config.ffmpegThreads),
        outputPath,
      ];
      return {
        bin: config.ffmpegBin,
        args,
        cwd: workspace.videoDir,
        displayCommand: `${config.ffmpegBin} ${args.join(" ")}`,
      };
    }

    case "openmontage":
    case "custom": {
      if (!options.customCommand) {
        throw new Error(
          `Engine "${options.engine}" requires "customCommand" (e.g. "npm run render" or a script that writes to $OUTPUT_VIDEO_PATH).`
        );
      }
      return {
        bin: "/bin/sh",
        args: ["-lc", options.customCommand],
        cwd: workspace.videoDir,
        displayCommand: options.customCommand,
      };
    }
  }
}
