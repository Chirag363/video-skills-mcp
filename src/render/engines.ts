import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ServerConfig } from "../config.js";
import { VideoEngine, WorkspaceManifest } from "../types.js";
import { resolveInsideRoot } from "../workspaces/safePath.js";

/** These run code or commands from the workspace, so they need ALLOW_UNSAFE_TOOLS. */
const UNSAFE_ENGINES: VideoEngine[] = ["remotion", "ffmpeg", "openmontage", "custom"];

const require = createRequire(import.meta.url);

/** The pinned CLI from this package, never a download at render time. */
export function hyperframesCli(): string {
  const manifest = require.resolve("hyperframes/package.json");
  const { bin } = require(manifest) as { bin: Record<string, string> | string };
  return path.join(path.dirname(manifest), typeof bin === "string" ? bin : bin.hyperframes);
}

/**
 * Copies a project so that GSAP loads from the build inside HyperFrames instead of the CDN.
 * `hyperframes render` does this by itself, `hyperframes check` does not. The project is not changed.
 */
export function copyForOfflineCheck(projectDir: string, target: string): void {
  fs.cpSync(projectDir, target, { recursive: true });
  const vendored = path.join(path.dirname(require.resolve("hyperframes/package.json")), "dist/vendor/npm");
  const page = path.join(target, "index.html");
  // ponytail: only index.html; add sub-compositions if a project loads GSAP from one
  const html = fs.readFileSync(page, "utf8").replace(
    /https:\/\/cdn\.jsdelivr\.net\/npm\/(gsap@[\d.]+\/dist\/\w+(?:\.min)?\.js)/g,
    (url, file: string) => {
      if (!fs.existsSync(path.join(vendored, file))) return url;
      fs.cpSync(path.join(vendored, file), path.join(target, "vendor-npm", file));
      return `vendor-npm/${file}`;
    }
  );
  fs.writeFileSync(page, html);
}

/** A HyperFrames project folder inside video/. */
export function resolveProjectDir(workspace: WorkspaceManifest, projectDir = "."): string {
  const dir = resolveInsideRoot(workspace.videoDir, projectDir);
  if (!fs.existsSync(path.join(dir, "index.html"))) {
    throw new Error(`No index.html in video/${projectDir === "." ? "" : projectDir}. Scaffold or write the composition first.`);
  }
  return dir;
}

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

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** HyperFrames only serves files inside the project folder, so staged assets are copied in next to it. */
export function syncProjectAssets(workspace: WorkspaceManifest, projectDir: string): void {
  if (!fs.existsSync(workspace.assetsDir)) return;
  fs.cpSync(workspace.assetsDir, resolveInsideRoot(projectDir, "assets"), { recursive: true });
}

function hyperframesStarter(o: {
  title: string; tagline: string; primary: string; bg: string; text: string;
  width: number; height: number; fps: number; durationSec: number;
}): string {
  const unit = Math.min(o.width, o.height) / 1080;
  const px = (n: number): string => `${Math.round(n * unit)}px`;
  const d = o.durationSec;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${o.width}, height=${o.height}" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${o.width}px; height: ${o.height}px; overflow: hidden; background: ${o.bg}; }
      #root { position: relative; width: ${o.width}px; height: ${o.height}px; overflow: hidden; background: ${o.bg}; color: ${o.text}; font-family: "Inter", sans-serif; }
      #scene { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: ${px(120)}; text-align: center; }
      #title { font-size: ${px(112)}; line-height: 1.05; font-weight: 700; letter-spacing: -0.03em; opacity: 0; }
      #rule { width: ${px(160)}; height: ${px(8)}; margin-top: ${px(40)}; border-radius: ${px(4)}; background: ${o.primary}; }
      #tagline { margin-top: ${px(40)}; font-size: ${px(44)}; line-height: 1.3; font-weight: 400; opacity: 0; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${d}" data-width="${o.width}" data-height="${o.height}" data-fps="${o.fps}">
      <div id="scene" class="clip" data-start="0" data-duration="${d}" data-track-index="0">
        <h1 id="title">${escapeHtml(o.title)}</h1>
        <div id="rule"></div>
        ${o.tagline ? `<p id="tagline">${escapeHtml(o.tagline)}</p>` : ""}
      </div>
      <!-- Music: <audio id="music" src="assets/music.mp3" data-start="0" data-duration="${d}" data-track-index="1" data-volume="0.6"></audio> -->
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      tl.fromTo("#title", { opacity: 0, y: ${Math.round(40 * unit)} }, { opacity: 1, y: 0, duration: 0.9, ease: "expo.out" }, 0.2);
      tl.fromTo("#rule", { scaleX: 0 }, { scaleX: 1, duration: ${Math.max(1, d - 1.2).toFixed(2)}, ease: "none" }, 0.6);
${o.tagline ? `      tl.fromTo("#tagline", { opacity: 0, y: ${Math.round(24 * unit)} }, { opacity: 1, y: 0, duration: 0.8, ease: "expo.out" }, 0.8);
` : ""}      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`;
}

// Remotion lets FFmpeg use every core, and each thread holds frames: 700 MB for 1080p. Only its config file can change that.
const REMOTION_CONFIG = `import { Config } from "@remotion/cli/config";

Config.overrideFfmpegCommand(({ args }) => {
  if (!args.includes("libx264")) return args;
  const input = args.indexOf("-i");
  const output = args.length - 1;
  return [
    ...args.slice(0, input), "-threads", "1", ...args.slice(input, output),
    "-threads", process.env.FFMPEG_THREADS || "2", "-x264-params", "rc-lookahead=10:sync-lookahead=0", args[output],
  ];
});
`;

/** Uses the Remotion packages of the image, so a project needs no install of its own. */
function linkRemotion(config: ServerConfig, videoDir: string): boolean {
  const modules = path.join(videoDir, "node_modules");
  const shared = config.remotionDir && path.join(config.remotionDir, "node_modules");
  if (!fs.existsSync(modules) && shared && fs.existsSync(shared)) fs.symlinkSync(shared, modules, "dir");
  return fs.existsSync(path.join(modules, "@remotion/cli"));
}

export function scaffoldVideoProject(
  config: ServerConfig,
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

  if (options.engine === "hyperframes") {
    add("index.html", hyperframesStarter({ title, tagline, primary, bg, text, width, height, fps, durationSec }));
    syncProjectAssets(workspace, workspace.videoDir);
    return {
      engine: options.engine,
      videoDir: workspace.videoDir,
      createdFiles,
      notes:
        "HyperFrames project in `video/`. Keep the contract: root `data-composition-id=\"main\"` with `data-duration`, and one paused GSAP timeline on `window.__timelines[\"main\"]`. Reference staged assets as `assets/<filename>`. Run `check_video_project` before rendering.",
    };
  }

  if (options.engine === "html-playwright") {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=${width}, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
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
    <h1 id="title">${escapeHtml(title)}</h1>
    <p id="tagline">${escapeHtml(tagline)}</p>
  </div>
  <script>
    // Deterministic seekable animation entrypoint (html-playwright calls it once per frame)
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
    return {
      engine: options.engine,
      videoDir: workspace.videoDir,
      createdFiles,
      notes:
        "Seekable HTML composition in `video/index.html`: `window.__seekTo(seconds)` must draw any moment on its own. Reference staged assets as `../assets/<filename>`. Pass `audio` to `start_render_job` for music.",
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
        <h1 style={{ fontSize: 96, margin: 0 }}>{${JSON.stringify(title)}}</h1>
        <p style={{ fontSize: 36, opacity: 0.85 }}>{${JSON.stringify(tagline)}}</p>
      </div>
    </AbsoluteFill>
  );
};
`
    );
    const ready = linkRemotion(config, workspace.videoDir);
    return {
      engine: "remotion",
      videoDir: workspace.videoDir,
      createdFiles,
      notes: ready
        ? "Remotion project in `video/`, ready to render with engine `remotion`. The common @remotion packages are installed. For others, delete `video/node_modules` (a link) and run `npm install` with run_workspace_command."
        : "Remotion project in `video/`. Run `npm install` with run_workspace_command before rendering with engine `remotion`.",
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
  projectDir?: string;
  quality?: "draft" | "delivery";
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
  if (!config.allowUnsafeTools && (UNSAFE_ENGINES.includes(options.engine) || extraArgs.length > 0)) {
    throw new Error(
      extraArgs.length > 0
        ? "extraArgs are turned off on this server."
        : `Engine "${options.engine}" is turned off on this server. Use hyperframes or html-playwright.`
    );
  }

  switch (options.engine) {
    case "hyperframes": {
      const projectDir = resolveProjectDir(workspace, options.projectDir);
      if (options.entryFile) resolveInsideRoot(projectDir, options.entryFile);
      syncProjectAssets(workspace, projectDir);
      const args = [
        "render",
        "--output", outputPath,
        "--quality", options.quality ?? "delivery",
        "--workers", "1",
        "--no-browser-gpu",
        "--refuse-outside-files",
        ...(options.fps ? ["--fps", String(options.fps)] : []),
        ...(options.entryFile && options.entryFile !== "index.html" ? [`--composition=${options.entryFile}`] : []),
        ...extraArgs,
      ];
      return {
        bin: process.execPath,
        args: [hyperframesCli(), ...args],
        cwd: projectDir,
        displayCommand: `hyperframes ${args.join(" ")}`,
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
      const cli = path.join(workspace.videoDir, "node_modules/@remotion/cli/remotion-cli.js");
      if (!linkRemotion(config, workspace.videoDir)) {
        throw new Error("Remotion is not installed in this project. Run `npm install` in video/ with run_workspace_command.");
      }
      if (!fs.readdirSync(workspace.videoDir).some((f) => /^remotion\.config\.\w+$/.test(f))) {
        fs.writeFileSync(path.join(workspace.videoDir, "remotion.config.js"), REMOTION_CONFIG);
      }
      const args = [
        "render",
        entry,
        comp,
        outputPath,
        ...(!hasConcurrency ? [`--concurrency=${config.remotionConcurrency}`] : []),
        ...(config.chromiumBin && !hasBrowser
          ? [`--browser-executable=${config.chromiumBin}`]
          : []),
        // Rspack bundles in 200 MB where webpack takes 1.2 GB. Encoding waits until the browser is done.
        "--rspack",
        "--disallow-parallel-encoding",
        "--offthreadvideo-cache-size-in-bytes=134217728",
        "--bundle-cache=false",
        ...(options.quality === "draft" ? ["--scale=0.5"] : []),
        ...extraArgs,
      ];
      return {
        bin: process.execPath,
        args: ["--max-semi-space-size=2", cli, ...args],
        cwd: workspace.videoDir,
        displayCommand: `remotion ${args.join(" ")}`,
      };
    }

    case "html-playwright": {
      const entry = options.entryFile || "index.html";
      if (!fs.existsSync(resolveInsideRoot(workspace.videoDir, entry))) {
        throw new Error(`video/${entry} does not exist. Scaffold or write the composition first.`);
      }
      const args = [
        "--workspace", workspace.rootDir,
        `--entry=${entry}`,
        "--output", outputPath,
        "--width", String(width),
        "--height", String(height),
        "--fps", String(fps),
        "--duration", String(durationSec),
        ...(options.quality === "draft" ? ["--scale", "0.5"] : []),
        ...extraArgs,
      ];
      const script = path.join(import.meta.dirname, `htmlRenderer${path.extname(import.meta.filename)}`);
      return {
        bin: process.execPath,
        // Frames are kept outside this heap, so a small one is enough.
        args: ["--max-old-space-size=128", "--max-semi-space-size=2", script, ...args],
        cwd: workspace.videoDir,
        displayCommand: `html-playwright --entry ${entry} --width ${width} --height ${height} --fps ${fps} --duration ${durationSec}`,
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
        args: ["-c", options.customCommand],
        cwd: workspace.videoDir,
        displayCommand: options.customCommand,
      };
    }
  }
}
