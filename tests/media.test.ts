// Every processing tool on a real clip, checked with ffprobe. Needs FFmpeg.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RenderSlots } from "../src/render/slots.js";
import { AppContext, createAppContext, createMcpServer } from "../src/server/createMcpServer.js";
import { RenderJob } from "../src/types.js";
import { has, httpConfig, tempDir, wait } from "./helpers.js";

// Some FFmpeg builds come without libass. The Docker image has it.
const hasSubtitles = has("ffmpeg") && / subtitles /.test(execFileSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }));
if (process.env.REQUIRE_RENDER_TESTS && !hasSubtitles) throw new Error("FFmpeg with libass is required.");
const make = (file: string, ...args: string[]): void => {
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args, file]);
};
const probe = (file: string): { streams: any[]; format: any } =>
  JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file], { encoding: "utf8" }));

describe.skipIf(!has("ffmpeg") || !has("ffprobe"))("video processing", () => {
  let tmp: string;
  let ctx: AppContext;
  let client: Client;
  let workspaceId: string;
  let assets: string;

  /** Calls a tool and waits for its job. */
  async function run(name: string, args: object): Promise<RenderJob & { probe: ReturnType<typeof probe>; video: any; audio: any }> {
    const res = (await client.callTool({ name, arguments: { workspaceId, waitMs: 0, ...args } })) as any;
    expect(res.isError, res.content[0].text).toBeFalsy();
    const { id } = JSON.parse(res.content[0].text);
    let job = ctx.renderJobs.getJob(id);
    while (["queued", "running"].includes(job.status)) {
      await wait(30);
      job = ctx.renderJobs.getJob(id);
    }
    expect(job.status, `${job.error}\n${job.logs.join("\n")}`).toBe("completed");
    const result = probe(job.outputPath);
    return {
      ...job, probe: result,
      video: result.streams.find((s) => s.codec_type === "video"),
      audio: result.streams.find((s) => s.codec_type === "audio"),
    };
  }
  async function refused(name: string, args: object): Promise<string> {
    const res = (await client.callTool({ name, arguments: { workspaceId, ...args } })) as any;
    expect(res.isError, res.content[0].text).toBe(true);
    return res.content[0].text;
  }

  beforeAll(async () => {
    tmp = tempDir("video-media");
    ctx = createAppContext(httpConfig(path.join(tmp, "data"), { maxVideoSeconds: 60, maxVideoPixels: 1e6 }));
    client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([createMcpServer(ctx).connect(a), client.connect(b)]);
    const ws = await ctx.workspaces.createAssetWorkspace({ brief: { title: "Media" } });
    workspaceId = ws.id;
    assets = ws.assetsDir;
    const clip = ["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=4", "-f", "lavfi", "-i", "sine=440:d=4", "-c:a", "aac", "-pix_fmt", "yuv420p", "-g", "30"];
    make(path.join(assets, "clip.mp4"), ...clip);
    make(path.join(assets, "other.mp4"), "-f", "lavfi", "-i", "testsrc=s=320x480:r=25:d=2", "-pix_fmt", "yuv420p"); // upright, no sound
    try {
      make(path.join(assets, "turned.mp4"), "-display_rotation", "90", "-i", path.join(assets, "clip.mp4"), "-c", "copy");
    } catch {
      make(path.join(assets, "turned.mp4"), "-i", path.join(assets, "clip.mp4"), "-c", "copy", "-metadata:s:v:0", "rotate=90"); // before FFmpeg 6
    }
    make(path.join(assets, "music.mp3"), "-f", "lavfi", "-i", "sine=880:d=1");
    fs.writeFileSync(path.join(assets, "words.srt"), "1\n00:00:00,000 --> 00:00:03,000\nHello there\n");
  });
  afterAll(async () => {
    await client?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("reads facts, with the size as a phone shows it", async () => {
    const info = async (input: string) =>
      JSON.parse(((await client.callTool({ name: "get_media_info", arguments: { workspaceId, input } })) as any).content[0].text);
    expect(await info("assets/clip.mp4")).toMatchObject({ durationSec: 4, video: { codec: "h264", width: 640, height: 360, fps: 30 }, audio: { codec: "aac" } });
    expect((await info("assets/turned.mp4")).video).toMatchObject({ width: 360, height: 640 });
  });

  it("trims on a keyframe without re-encoding, and exactly anywhere else", async () => {
    const copied = await run("trim_video", { input: "assets/clip.mp4", startSec: 1, endSec: 3 });
    expect(copied.note).toMatch(/without re-encoding/);
    expect(Math.abs(Number(copied.probe.format.duration) - 2)).toBeLessThan(0.2);
    const exact = await run("trim_video", { input: "assets/clip.mp4", startSec: 1.4, endSec: 2.9 });
    expect(exact.note).toBeUndefined();
    expect(Number(exact.video.nb_frames)).toBe(45);
  });

  it("compresses to a quality and to a size", async () => {
    const small = await run("compress_video", { input: "assets/clip.mp4", quality: "small", maxResolution: 240 });
    expect(small.video).toMatchObject({ width: 426, height: 240 });
    expect(small.metadata!.sizeBytes).toBeLessThan(fs.statSync(path.join(assets, "clip.mp4")).size);
    const sized = await run("compress_video", { input: "assets/clip.mp4", targetSizeMB: 0.2 });
    expect(sized.metadata!.sizeBytes).toBeLessThanOrEqual(200_000);
    expect(await refused("compress_video", { input: "assets/clip.mp4", targetSizeMB: 0.01 })).toMatch(/too small/);
  });

  it("changes the shape, also of an upright phone clip", async () => {
    for (const [aspectRatio, width, height] of [["9:16", 202, 360], ["1:1", 360, 360], ["4:5", 288, 360], ["16:9", 640, 360]] as const) {
      const { video } = await run("resize_video", { input: "assets/clip.mp4", aspectRatio });
      expect([video.width, video.height], aspectRatio).toEqual([width, height]);
    }
    const padded = await run("resize_video", { input: "assets/turned.mp4", width: 640, height: 360, fit: "pad", padColor: "#ff0000" });
    expect([padded.video.width, padded.video.height]).toEqual([640, 360]);
  });

  it("converts, copying the picture when it can", async () => {
    expect((await run("convert_video", { input: "assets/clip.mp4", format: "mkv" })).note).toMatch(/Only the container/);
    const webm = await run("convert_video", { input: "assets/other.mp4", format: "webm" });
    expect(webm.video.codec_name).toBe("vp9");
    const gif = await run("convert_video", { input: "assets/other.mp4", format: "gif", width: 160 });
    expect(gif.video).toMatchObject({ codec_name: "gif", width: 160 });
  });

  it("joins matching clips by copying and different ones by matching them", async () => {
    const same = await run("join_videos", { inputs: ["assets/clip.mp4", "assets/clip.mp4"] });
    expect(same.note).toMatch(/without re-encoding/);
    expect(Number(same.probe.format.duration)).toBeCloseTo(8, 0);
    const mixed = await run("join_videos", { inputs: ["assets/clip.mp4", "assets/other.mp4", "assets/turned.mp4"] });
    expect(mixed.video).toMatchObject({ width: 640, height: 360 });
    expect(mixed.audio).toBeTruthy();
    expect(Number(mixed.probe.format.duration)).toBeCloseTo(10, 0);
  });

  it("replaces, mixes and removes sound without touching the picture", async () => {
    const picture = (file: string) => execFileSync("ffmpeg", ["-loglevel", "error", "-i", file, "-map", "0:v", "-c", "copy", "-f", "md5", "-"], { encoding: "utf8" });
    const before = picture(path.join(assets, "clip.mp4"));
    for (const args of [{ mode: "replace", loop: true }, { mode: "mix", volume: 0.5 }]) {
      const job = await run("change_audio", { input: "assets/clip.mp4", audio: "assets/music.mp3", ...args });
      expect(job.audio.codec_name).toBe("aac");
      expect(Number(job.probe.format.duration)).toBeCloseTo(4, 1);
      expect(picture(job.outputPath)).toBe(before);
    }
    expect((await run("change_audio", { input: "assets/clip.mp4", mode: "remove" })).audio).toBeUndefined();
    expect(await refused("change_audio", { input: "assets/clip.mp4", audio: "assets/music.mp3", mode: "replace", startSec: 5 })).toMatch(/only 1/);
  });

  it.skipIf(!hasSubtitles)("burns in captions", async () => {
    const plain = await run("resize_video", { input: "assets/clip.mp4", width: 640, height: 360 });
    const job = await run("burn_captions", { input: "assets/clip.mp4", subtitles: "assets/words.srt", size: "large" });
    const pixels = (file: string) => execFileSync("ffmpeg", ["-loglevel", "error", "-ss", "1", "-i", file, "-frames:v", "1", "-vf", "crop=iw:ih/3:0:ih*2/3,format=gray", "-f", "rawvideo", "-"]);
    const [a, b] = [pixels(plain.outputPath), pixels(job.outputPath)];
    expect(a.filter((v, i) => Math.abs(v - b[i]) > 60).length).toBeGreaterThan(300);
    expect(await refused("burn_captions", { input: "assets/clip.mp4", subtitles: "assets/music.mp3" })).toMatch(/\.srt/);
  });

  it("extracts sound and stills", async () => {
    expect((await run("extract_audio", { input: "assets/clip.mp4", format: "mp3" })).audio.codec_name).toBe("mp3");
    const stills = await run("extract_frames", { input: "assets/clip.mp4", everySec: 1, maxWidth: 320 });
    expect(stills.keyframes.map((k) => k.timestampSec)).toEqual([0, 1, 2, 3]);
    expect(stills.keyframes.every((k) => fs.statSync(k.localPath).size > 1000)).toBe(true);
    expect(stills.video.width).toBe(320);
  });

  it("continues from an earlier result, and puts a result into a composition", async () => {
    const first = await run("trim_video", { input: "assets/clip.mp4", startSec: 0, endSec: 2 });
    const second = await run("resize_video", { input: first.id, aspectRatio: "1:1" });
    expect(Math.abs(Number(second.probe.format.duration) - 2)).toBeLessThan(0.2);
    const res = (await client.callTool({ name: "stage_asset", arguments: { workspaceId, asset: { name: "square.mp4", jobId: second.id } } })) as any;
    expect(JSON.parse(res.content[0].text).relativePath).toBe("assets/square.mp4");
  });

  it("refuses bad, oversized and playlist inputs with a clear message", async () => {
    const write = (name: string, text: string) => fs.writeFileSync(path.join(assets, name), text);
    write("broken.mp4", "not a video");
    write("list.m3u8", `#EXTM3U\n#EXTINF:4,\n${path.join(assets, "clip.mp4")}\n#EXT-X-ENDLIST\n`);
    write("list.mp4", fs.readFileSync(path.join(assets, "list.m3u8"), "utf8"));
    write("concat.mp4", `ffconcat version 1.0\nfile 'clip.mp4'\n`);
    for (const input of ["broken.mp4", "list.m3u8", "list.mp4", "concat.mp4"]) {
      expect(await refused("trim_video", { input: `assets/${input}`, startSec: 0 }), input).toMatch(/not a video or audio file/);
    }
    make(path.join(assets, "long.mp4"), "-f", "lavfi", "-i", "color=s=64x64:r=1:d=90");
    make(path.join(assets, "big.mp4"), "-f", "lavfi", "-i", "color=s=1920x1080:r=1:d=1");
    expect(await refused("trim_video", { input: "assets/long.mp4", startSec: 0 })).toMatch(/limit here is 1 minutes/);
    expect(await refused("trim_video", { input: "assets/big.mp4", startSec: 0 })).toMatch(/1920x1080/);
    expect(await refused("trim_video", { input: "../../outside.mp4", startSec: 0 })).toMatch(/escapes workspace/);
    expect(await refused("trim_video", { input: "assets/clip.mp4", startSec: 9 })).toMatch(/4 s long/);
    expect(await refused("resize_video", { input: "assets/clip.mp4", aspectRatio: "1:1", padColor: "red:x=1" })).toMatch(/padColor/);
  });
});

describe("waiting for memory", () => {
  it("queues a job until there is room, and refuses one that can never fit", async () => {
    let availableMb = 100;
    const slots = new RenderSlots({ max: 1, maxWaitMs: 60_000, memory: () => ({ totalMb: 5000, availableMb }) });
    const job = slots.run(async () => "done", 500);
    await wait(50);
    expect(slots.stats()).toMatchObject({ active: 0, queued: 1, waitingForMemory: true });
    availableMb = 800;
    expect(await job).toBe("done");
    await expect(slots.run(async () => "done", 6000)).rejects.toThrow(/needs about 6000 MB/);
  }, 15_000);
});
