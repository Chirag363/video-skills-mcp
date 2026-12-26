// Real renders. They need FFmpeg and a Chromium (CHROMIUM_BIN); the Docker image has both.
import { ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { AppContext, createAppContext } from "../src/server/createMcpServer.js";
import { HttpServerHandle, startHttpServer } from "../src/transports/http.js";
import { RenderJob } from "../src/types.js";
import { has, httpConfig, tempDir, wait } from "./helpers.js";

const ffmpeg = has("ffmpeg") && has("ffprobe");
const browser = Boolean(loadConfig([]).chromiumBin);
if (process.env.REQUIRE_RENDER_TESTS && !(ffmpeg && browser)) throw new Error("FFmpeg and a browser are required.");

let tmp: string;
let ctx: AppContext;
beforeAll(() => {
  tmp = tempDir("video-render");
  ctx = createAppContext(httpConfig(path.join(tmp, "data"), { statelessHttp: true }));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function finished(job: RenderJob): Promise<RenderJob> {
  while (job.status === "queued" || job.status === "running") await wait(100);
  expect(job.status, `${job.error}\n${job.logs.join("\n")}`).toBe("completed");
  return job;
}

function tone(file: string, seconds: number): void {
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=440:duration=${seconds}`, file]);
}

/** Average brightness of one frame, to tell a drawn frame from an empty one. */
function brightness(video: string, at: number): number {
  const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-ss", String(at), "-i", video, "-frames:v", "1", "-vf", "scale=64:36,format=gray", "-f", "rawvideo", "-"]);
  return raw.reduce((sum, v) => sum + v, 0) / raw.length;
}

describe.skipIf(!ffmpeg || !browser)("real renders", () => {
  it("renders html-playwright to an MP4 with an audio track", async () => {
    const ws = await ctx.workspaces.createAssetWorkspace({
      brief: { title: "Nova Launch", tagline: "Built from a brief", targetDurationSec: 2, brand: { backgroundColor: "#000000", textColor: "#ffffff" } },
    });
    tone(path.join(ws.assetsDir, "music.mp3"), 1);
    const { scaffoldVideoProject } = await import("../src/render/engines.js");
    scaffoldVideoProject(ctx.config, ws, { engine: "html-playwright", width: 640, height: 360 });
    const job = await finished(
      await ctx.renderJobs.startRender({
        workspaceId: ws.id, engine: "html-playwright", width: 640, height: 360, fps: 10,
        audio: { path: "assets/music.mp3", loop: true },
      })
    );
    expect(job.metadata).toMatchObject({ width: 640, height: 360, fps: 10, codec: "h264", hasAudio: true });
    expect(job.metadata!.durationSec).toBeCloseTo(2, 0);
    expect(job.keyframes).toHaveLength(4);
    expect(brightness(job.outputPath, 1.5)).toBeGreaterThan(brightness(job.outputPath, 0) + 2);

    const cropped = await ctx.renderJobs.startRender({ workspaceId: ws.id, engine: "html-playwright", width: 320, height: 180, waitMs: 60_000 });
    expect(cropped.status).toBe("failed");
    expect(cropped.logs.join("\n")).toMatch(/would be cut off/);
  }, 90_000);

  it("passes HyperFrames' own check with the untouched starter, and renders it", async () => {
    const ws = await ctx.workspaces.createAssetWorkspace({
      brief: { title: "Nova Launch", tagline: "Built from a brief", targetDurationSec: 3 },
    });
    const { scaffoldVideoProject } = await import("../src/render/engines.js");
    scaffoldVideoProject(ctx.config, ws, { engine: "hyperframes" });
    const check = await ctx.renderJobs.checkProject(ws.id);
    expect(check.passed, JSON.stringify(check.report, null, 1).slice(0, 6000)).toBe(true);
    const job = await finished(
      await ctx.renderJobs.startRender({ workspaceId: ws.id, engine: "hyperframes", quality: "draft" })
    );
    expect(job.metadata).toMatchObject({ width: 1920, height: 1080, fps: 30, hasAudio: false });
    expect(job.metadata!.durationSec).toBeCloseTo(3, 0);
    expect(brightness(job.outputPath, 2)).toBeGreaterThan(brightness(job.outputPath, 0) + 1);
  }, 120_000);
});

describe.skipIf(!ffmpeg)("file bridge", () => {
  let handle: HttpServerHandle;
  let bridge: ChildProcessWithoutNullStreams;
  let bot: string;
  const waiting = new Map<number, (reply: { result: any }) => void>();
  let nextId = 1;

  const rpc = (method: string, params: object = {}): Promise<{ result: any }> =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const call = async (name: string, args: object): Promise<{ isError?: boolean; text: string }> => {
    const { result } = await rpc("tools/call", { name, arguments: args });
    return { isError: result.isError, text: result.content[0].text };
  };

  beforeAll(async () => {
    handle = await startHttpServer(ctx);
    bot = path.join(tmp, "agent/workspaces/bot-1");
    fs.mkdirSync(path.join(tmp, "agent/attachments"), { recursive: true });
    fs.mkdirSync(bot, { recursive: true });
    fs.writeFileSync(path.join(tmp, "video.key"), "test-secret-token\n");
    bridge = spawn(process.execPath, [path.resolve("bridge/video-bridge.cjs")], {
      env: {
        PATH: process.env.PATH,
        VIDEO_BASE_URL: `http://127.0.0.1:${handle.port}`,
        VIDEO_KEY_FILE: path.join(tmp, "video.key"),
        VIDEO_READ_ROOTS: [path.join(tmp, "agent/attachments"), path.join(tmp, "agent/workspaces")].join(path.delimiter),
        VIDEO_WRITE_ROOTS: path.join(tmp, "agent/workspaces"),
      },
    });
    createInterface({ input: bridge.stdout }).on("line", (line) => {
      const reply = JSON.parse(line);
      waiting.get(reply.id)?.(reply);
    });
  });
  afterAll(async () => {
    bridge.kill();
    await handle.close();
  });

  it("uploads a file, passes tools through, and brings the video back", async () => {
    expect((await rpc("initialize")).result.instructions).toContain("review_video_brief");
    const names = (await rpc("tools/list")).result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["video_upload_file", "video_download", "create_asset_workspace"]));

    const ws = JSON.parse((await call("create_asset_workspace", { title: "Bridge" })).text);
    const logo = path.join(tmp, "agent/attachments/logo.png");
    fs.writeFileSync(logo, Buffer.alloc(300_000, 7));
    expect(JSON.parse((await call("video_upload_file", { workspaceId: ws.id, path: logo })).text)).toMatchObject({
      relativePath: "assets/logo.png", sizeBytes: 300_000, source: "upload",
    });
    expect(fs.readFileSync(path.join(ws.assetsDir, "logo.png")).equals(fs.readFileSync(logo))).toBe(true);

    ctx.config.allowUnsafeTools = true; // a quick test video instead of a browser render
    const job = await finished(await ctx.renderJobs.startRender({ workspaceId: ws.id, engine: "ffmpeg", width: 320, height: 180, durationSec: 1 }));
    ctx.config.allowUnsafeTools = false;
    const saved = JSON.parse((await call("video_download", { jobId: job.id, folder: bot, frames: true })).text);
    expect(saved.path).toBe(path.join(bot, "video-output", `${job.id}.mp4`));
    expect(fs.readFileSync(saved.path).equals(fs.readFileSync(job.outputPath))).toBe(true);
    expect(saved.frames).toHaveLength(4);
  }, 30_000);

  it("reads and writes only where it is allowed to", async () => {
    const ws = JSON.parse((await call("create_asset_workspace", { title: "Bridge" })).text);
    const outside = path.join(tmp, "secret.png");
    fs.writeFileSync(outside, "x");
    fs.symlinkSync(outside, path.join(bot, "link.png"));
    fs.writeFileSync(path.join(bot, ".hidden.png"), "x");
    fs.writeFileSync(path.join(bot, "notes.txt"), "x");
    for (const file of [outside, path.join(bot, "link.png"), path.join(bot, ".hidden.png"), path.join(bot, "notes.txt"), "/etc/passwd"]) {
      expect((await call("video_upload_file", { workspaceId: ws.id, path: file })).isError, file).toBe(true);
    }
    expect((await call("video_download", { jobId: "render-00", folder: tmp })).text).toMatch(/working folders/);
    expect((await call("video_upload_file", { workspaceId: "nope", path: path.join(tmp, "agent/attachments/logo.png") })).text).toMatch(/not found/);
  });
});
