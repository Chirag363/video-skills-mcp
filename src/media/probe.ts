import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../childEnv.js";
import { ServerConfig } from "../config.js";
import { inputGuard } from "../ffmpeg.js";

const execFileAsync = promisify(execFile);

export interface MediaInfo {
  container: string;
  sizeBytes: number;
  durationSec: number;
  bitrateKbps: number;
  video?: {
    codec: string;
    /** As shown, after the rotation stored by phones. */
    width: number;
    height: number;
    rotation: number;
    fps: number;
    pixelFormat: string;
    hdr: boolean;
    /** Differs when two files cannot share one stream without re-encoding. */
    signature: string;
  };
  audio?: { codec: string; sampleRate: number; channels: number };
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  color_transfer?: string;
  sample_aspect_ratio?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  time_base?: string;
  sample_rate?: string;
  channels?: number;
  extradata_hash?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: Array<{ rotation?: number }>;
}

const rate = (value?: string): number => {
  const [n, d] = (value ?? "").split("/").map(Number);
  return n && d ? n / d : 0;
};

export async function ffprobe<T>(config: ServerConfig, file: string, args: string[], formats?: string): Promise<T> {
  try {
    const { stdout } = await execFileAsync(
      config.ffprobeBin,
      ["-v", "error", ...inputGuard(formats), ...args, "-of", "json", path.resolve(file)],
      { timeout: 30_000, maxBuffer: 1024 * 1024, env: childEnv(config) }
    );
    return JSON.parse(stdout) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error("ffprobe is not installed.");
    throw new Error(`"${path.basename(file)}" is not a video or audio file this server can read.`);
  }
}

export async function probeMedia(config: ServerConfig, file: string): Promise<MediaInfo> {
  const sizeBytes = fs.statSync(file).size;
  const { streams = [], format = {} } = await ffprobe<{
    streams?: ProbeStream[];
    format?: { duration?: string; format_name?: string };
  }>(config, file, ["-show_format", "-show_streams", "-show_data_hash", "md5"]);
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic && s.width && s.height);
  const audio = streams.find((s) => s.codec_type === "audio");
  if (!video && !audio) throw new Error(`"${path.basename(file)}" has no video or audio.`);

  const durationSec = Number(format.duration ?? video?.duration ?? audio?.duration) || 0;
  const rotation = ((video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0) % 360 + 360) % 360;
  const turned = rotation === 90 || rotation === 270;
  return {
    container: format.format_name ?? "",
    sizeBytes,
    durationSec,
    bitrateKbps: durationSec ? Math.round((sizeBytes * 8) / durationSec / 1000) : 0,
    video: video && {
      codec: video.codec_name ?? "",
      width: (turned ? video.height : video.width)!,
      height: (turned ? video.width : video.height)!,
      rotation,
      fps: Math.round((rate(video.avg_frame_rate) || rate(video.r_frame_rate)) * 100) / 100,
      pixelFormat: video.pix_fmt ?? "",
      hdr: ["smpte2084", "arib-std-b67"].includes(video.color_transfer ?? ""),
      signature: JSON.stringify([
        video.codec_name, video.width, video.height, video.pix_fmt, video.sample_aspect_ratio, video.r_frame_rate,
        video.time_base, video.extradata_hash, rotation, video.color_transfer,
      ]),
    },
    audio: audio && {
      codec: audio.codec_name ?? "",
      sampleRate: Number(audio.sample_rate) || 0,
      channels: audio.channels ?? 0,
    },
  };
}

/** Refuses inputs that could take over the machine. */
export function assertWithinLimits(config: ServerConfig, name: string, info: MediaInfo): void {
  if (info.sizeBytes > config.maxUploadBytes) {
    throw new Error(`"${name}" is larger than ${Math.round(config.maxUploadBytes / 1024 ** 2)} MB.`);
  }
  if (!info.durationSec) throw new Error(`Could not read how long "${name}" is, so it was not processed.`);
  if (info.durationSec > config.maxVideoSeconds) {
    throw new Error(
      `"${name}" is ${Math.ceil(info.durationSec / 60)} minutes long. The limit here is ${Math.round(config.maxVideoSeconds / 60)} minutes.`
    );
  }
  const pixels = (info.video?.width ?? 0) * (info.video?.height ?? 0);
  if (pixels > config.maxVideoPixels) {
    throw new Error(
      `"${name}" is ${info.video!.width}x${info.video!.height}. The limit here is ${config.maxVideoPixels / 1e6} megapixels.`
    );
  }
}
