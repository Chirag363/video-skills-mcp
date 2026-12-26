import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ServerConfig } from "../../config.js";
import {
  burnCaptions, changeAudio, compress, convert, extractAudio, extractFrames, join, Plan, resize, Source, trim,
} from "../../media/operations.js";
import { RenderJobManager } from "../../render/runner.js";
import { errorResult, jobView, jsonResult } from "./results.js";

const input = z.string().min(1).describe("File in the workspace, e.g. 'assets/clip.mp4', or the id of a finished job to continue from its result.");
const seconds = z.number().min(0);
const side = z.number().int().min(16).max(7680);
const common = {
  workspaceId: z.string().min(1),
  waitMs: z.number().int().min(0).max(60000).optional().describe("Milliseconds to wait before returning (default 2000). Poll get_render_job if it is still running."),
};
const shape = {
  aspectRatio: z.enum(["16:9", "9:16", "1:1", "4:5"]).optional(),
  width: side.optional(),
  height: side.optional(),
  fit: z.enum(["crop", "pad"]).optional().describe("'crop' fills the frame and cuts the edges off, 'pad' keeps everything and adds bars."),
  position: z.enum(["center", "left", "right", "top", "bottom"]).optional().describe("Which part to keep when cropping (default center)."),
  padColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional().describe("Colour of the bars, e.g. '#ffffff' (default black)."),
};

/** Video processing. Each tool takes checked values and builds the FFmpeg call itself; nothing is passed through. */
export function registerMediaTools(server: McpServer, renderJobs: RenderJobManager, config: ServerConfig): void {
  type Common = { workspaceId: string; waitMs?: number };

  function tool<S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    inputSchema: S,
    plan: (args: z.objectOutputType<S, z.ZodTypeAny>, source: (file: string) => Promise<Source>, workspaceId: string) => Plan | Promise<Plan>
  ): void {
    const schema: z.ZodRawShape = { ...common, ...inputSchema };
    server.registerTool(name, { title, description: `${description} Runs as a job: poll get_render_job.`, inputSchema: schema }, async (raw: unknown) => {
      try {
        const args = raw as z.objectOutputType<S, z.ZodTypeAny> & Common;
        const made = await plan(args, (file) => renderJobs.source(args.workspaceId, file), args.workspaceId);
        return jsonResult(jobView(await renderJobs.startProcessing(args.workspaceId, name, made, args.waitMs), 10));
      } catch (err) {
        return errorResult(err);
      }
    });
  }

  server.registerTool(
    "get_media_info",
    {
      title: "Get Media Info",
      description: "Length, size, resolution, frame rate and codecs of a video or audio file.",
      inputSchema: { workspaceId: common.workspaceId, input },
    },
    async (args) => {
      try {
        const { name, info } = await renderJobs.source(args.workspaceId, args.input);
        return jsonResult({ name, ...info, video: info.video && { ...info.video, signature: undefined } });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  tool("trim_video", "Trim Video", "Keep one part of a video or sound file.", { input, startSec: seconds, endSec: seconds.optional().describe("Default: the end.") },
    async (a, source) => trim(config, await source(a.input), a));

  tool("compress_video", "Compress Video", "Make a video smaller, to a quality level or to a size limit such as 16 MB for a chat app.",
    {
      input,
      quality: z.enum(["high", "balanced", "small"]).optional().describe("Default balanced. Ignored when targetSizeMB is set."),
      targetSizeMB: z.number().positive().max(100_000).optional().describe("The result will be at or just under this size."),
      maxResolution: side.optional().describe("Longest allowed shorter side, e.g. 720 for 720p."),
    },
    async (a, source) => compress(config, await source(a.input), a));

  tool("resize_video", "Resize or Crop Video", "Change the shape to 16:9, 9:16, 1:1 or 4:5, or to an exact size. Never enlarges to reach a shape.", { input, ...shape },
    async (a, source) => resize(config, await source(a.input), a));

  tool("convert_video", "Convert Video", "Change the format. Copies the picture without quality loss when the new format allows it.",
    {
      input,
      format: z.enum(["mp4", "mov", "mkv", "webm", "gif"]),
      width: side.optional().describe("GIF only (default 480)."),
      fps: z.number().int().min(1).max(25).optional().describe("GIF only (default 12)."),
    },
    async (a, source) => convert(config, await source(a.input), a));

  tool("join_videos", "Join Videos", "Put clips one after another. Different sizes and formats are matched to the first clip or to the given shape.",
    { inputs: z.array(input).min(2).max(50), ...shape },
    async (a, source) => {
      const sources: Source[] = [];
      for (const file of a.inputs) sources.push(await source(file));
      return join(config, sources, a);
    });

  tool("change_audio", "Change Audio", "Replace the sound of a video, mix a track under it, or remove the sound. The picture is not re-encoded.",
    {
      input,
      mode: z.enum(["replace", "mix", "remove"]),
      audio: input.optional().describe("Sound file, or a video whose sound to use. Needed for replace and mix."),
      volume: z.number().min(0).max(4).optional().describe("Of the new track (default 1)."),
      originalVolume: z.number().min(0).max(4).optional().describe("Of the existing sound, for mix (default 1)."),
      startSec: seconds.optional().describe("Where in the new track to start (default 0)."),
      loop: z.boolean().optional().describe("Repeat a track that is shorter than the video."),
      fadeOut: z.boolean().optional().describe("Fade the new track out at the end (default true)."),
    },
    async (a, source) => changeAudio(await source(a.input), a.audio && a.mode !== "remove" ? await source(a.audio) : undefined, a));

  tool("burn_captions", "Burn In Captions", "Draw the captions of an .srt, .vtt or .ass file onto the video.",
    {
      input,
      subtitles: z.string().min(1).describe("Caption file in the workspace, e.g. 'assets/captions.srt'."),
      size: z.enum(["small", "medium", "large"]).optional(),
      position: z.enum(["bottom", "top"]).optional(),
    },
    async (a, source, workspaceId) =>
      burnCaptions(config, await source(a.input), { file: renderJobs.resolveInput(workspaceId, a.subtitles), name: path.basename(a.subtitles) }, a));

  tool("extract_audio", "Extract Audio", "Save the sound of a video as a file.", { input, format: z.enum(["mp3", "m4a", "wav"]).default("mp3") },
    async (a, source) => extractAudio(await source(a.input), a));

  tool("extract_frames", "Extract Frames", "Save still images from a video, at given times or at a regular interval. Up to 60.",
    {
      input,
      timestampsSec: z.array(seconds).min(1).max(60).optional(),
      everySec: z.number().min(0.1).optional(),
      format: z.enum(["jpg", "png"]).optional().describe("Default jpg."),
      maxWidth: side.optional(),
    },
    async (a, source) => extractFrames(await source(a.input), a));
}
