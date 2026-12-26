// Runs as its own process: node htmlRenderer.js --workspace <dir> --entry index.html --output out.mp4 ...
// It lives with the server rather than in each workspace so that its imports resolve.
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { type Browser, chromium, type Page } from "playwright-core";

const { values } = parseArgs({
  options: {
    workspace: { type: "string" },
    entry: { type: "string", default: "index.html" },
    output: { type: "string" },
    width: { type: "string", default: "1920" },
    height: { type: "string", default: "1080" },
    fps: { type: "string", default: "30" },
    duration: { type: "string", default: "10" },
    // 0.5 draws a draft at half size
    scale: { type: "string", default: "1" },
  },
});
const workspace = path.resolve(values.workspace!);
const width = Number(values.width);
const height = Number(values.height);
const fps = Number(values.fps);
const duration = Number(values.duration);
const scale = Number(values.scale);
// Chromium's memory grows with every frame drawn, so it is restarted regularly. FFmpeg keeps running, so there is no seam.
const FRAMES_PER_BROWSER = Number(process.env.RENDER_SEGMENT_FRAMES || "300");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

// Relative import kept dynamic so this file also runs unbuilt, where the extension is .ts.
const ext = path.extname(import.meta.filename);
const { resolveInsideRoot } = (await import(`../workspaces/safePath${ext}`)) as typeof import("../workspaces/safePath.js");
const { fetchPublic } = (await import(`../net${ext}`)) as typeof import("../net.js");
const { x264Args } = (await import(`../ffmpeg${ext}`)) as typeof import("../ffmpeg.js");

const server = http.createServer((req, res) => {
  try {
    const rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname).slice(1);
    // Only what a composition uses. References and cloned source stay out of reach of the page.
    if (!/^(video|assets)\//.test(rel)) throw new Error("not served");
    const file = resolveInsideRoot(workspace, rel);
    if (!fs.statSync(file).isFile()) throw new Error("not a file");
    res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function openPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, serviceWorkers: "block" });
  await context.routeWebSocket(/.*/, (ws) => ws.close());
  await context.route(/.*/, async (route) => {
    const url = route.request().url();
    if (url.startsWith(`${origin}/`)) return route.continue();
    if (process.env.PRODUCER_RESTRICT_PAGE_NETWORK === "0") return route.continue();
    try {
      const response = await fetchPublic(url, { timeoutMs: 20_000 });
      const chunks: Buffer[] = [];
      for await (const chunk of response) chunks.push(chunk as Buffer);
      await route.fulfill({
        status: 200,
        contentType: response.headers["content-type"],
        headers: { "access-control-allow-origin": "*" },
        body: Buffer.concat(chunks),
      });
    } catch (err) {
      console.error(`[html-playwright] Blocked or failed: ${url} (${(err as Error).message})`);
      await route.abort().catch(() => {});
    }
  });

  const page = await context.newPage();
  page.on("pageerror", (err) => console.error(`[html-playwright] Page error: ${err.message}`));
  page.on("response", (res) => {
    if (res.status() >= 400) console.error(`[html-playwright] Missing file: ${new URL(res.url()).pathname}`);
  });
  const response = await page.goto(`${origin}/video/${values.entry}`, { waitUntil: "networkidle" });
  if (!response?.ok()) throw new Error(`Could not open video/${values.entry}`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  const size = await page.evaluate(() => [document.body.offsetWidth, document.body.offsetHeight]);
  if (size[0] > width || size[1] > height) {
    throw new Error(`The page is ${size.join("x")} but the video is ${width}x${height}, so part of it would be cut off. Pass the page's width and height.`);
  }
  return page;
}

const launch = (): Promise<Browser> =>
  chromium.launch({
    executablePath: process.env.CHROMIUM_BIN || undefined,
    args: [
      "--disable-dev-shm-usage",
      "--renderer-process-limit=1",
      "--disable-extensions",
      "--mute-audio",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      `--js-flags=--max-old-space-size=${Number(process.env.CHROMIUM_RENDERER_MAX_HEAP_MB || "512")}`,
    ],
  });

let browser = await launch();
let encoder: ReturnType<typeof spawn> | undefined;
try {
  let page = await openPage(browser);
  encoder = spawn(
    process.env.FFMPEG_BIN || "ffmpeg",
    [
      "-y", "-loglevel", "error",
      "-threads", "1", "-f", "image2pipe", "-c:v", "mjpeg", "-r", String(fps), "-i", "pipe:0",
      ...x264Args(Number(process.env.FFMPEG_THREADS || "2")), "-movflags", "+faststart",
      path.resolve(values.output!),
    ],
    { stdio: ["pipe", "inherit", "inherit"] }
  );
  const stdin = encoder.stdin!;
  const encoded = new Promise<void>((resolve, reject) => {
    encoder!.on("error", reject);
    stdin.on("error", reject);
    encoder!.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`))));
  });
  encoded.catch(() => {}); // Reported by the awaits below.

  const totalFrames = Math.max(1, Math.round(duration * fps));
  for (let frame = 0; frame < totalFrames; frame++) {
    if (frame > 0 && frame % FRAMES_PER_BROWSER === 0) {
      await browser.close();
      browser = await launch();
      page = await openPage(browser);
    }
    await page.evaluate((t) => {
      const w = window as unknown as {
        __seekTo?: (t: number) => void;
        gsap?: { globalTimeline?: { pause(t: number, suppress: boolean): void } };
      };
      if (typeof w.__seekTo === "function") w.__seekTo(t);
      else w.gsap?.globalTimeline?.pause(t, false);
    }, frame / fps);
    const image = await page.screenshot({ type: "jpeg", quality: 95 });
    if (!stdin.write(image)) await Promise.race([once(stdin, "drain"), encoded]);
    if (frame % fps === 0) console.log(`[html-playwright] Frame ${frame + 1}/${totalFrames}`);
  }
  stdin.end();
  await encoded;
} finally {
  encoder?.kill();
  await browser.close();
  server.close();
}
