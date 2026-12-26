import fs from "node:fs";
import path from "node:path";
import { ServerConfig } from "../config.js";
import { inputGuard, SUBTITLE_FORMATS, x264Args } from "../ffmpeg.js";
import { ffprobe, MediaInfo } from "./probe.js";

// Every FFmpeg argument is built here from checked values. Callers never pass options through.

export interface Source {
  file: string;
  name: string;
  info: MediaInfo;
}

export interface Plan {
  /** File name of the result. */
  output: string;
  /** FFmpeg runs, one after the other. `work` is an empty folder for files in between and the working directory. */
  steps: (work: string, output: string) => string[][];
  /** Pixels per frame to work on, from `load`; 0 when streams are only copied. */
  pixels: number;
  note?: string;
  /** Set when the point is a smaller file, to say so when it is not. */
  originalBytes?: number;
  /** Set when the result is a set of images. */
  frameTimes?: number[];
}

export type Aspect = "16:9" | "9:16" | "1:1" | "4:5";
type VideoFormat = "mp4" | "mov" | "mkv" | "webm";

const MAX_GIF_SECONDS = 30;
const MAX_FRAMES = 60;
const STANDARD: Record<Aspect, [number, number]> = {
  "16:9": [1920, 1080], "9:16": [1080, 1920], "1:1": [1080, 1080], "4:5": [1080, 1350],
};
/** What each container can hold, so a stream is copied when that gives a correct file. */
const HOLDS: Record<VideoFormat, { video: string[]; audio: string[] }> = {
  mp4: { video: ["h264", "hevc", "av1"], audio: ["aac", "mp3", "ac3", "eac3"] },
  mov: { video: ["h264", "hevc", "prores"], audio: ["aac", "mp3", "alac", "pcm_s16le"] },
  mkv: { video: ["h264", "hevc", "av1", "vp8", "vp9"], audio: ["aac", "mp3", "ac3", "eac3", "opus", "vorbis", "flac", "pcm_s16le"] },
  webm: { video: ["vp8", "vp9", "av1"], audio: ["opus", "vorbis"] },
};

const n = (value: number): string => String(Math.round(value * 1000) / 1000);
const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2);
const pixelsOf = (s: Source): number => (s.info.video ? s.info.video.width * s.info.video.height : 0);
/** Frame size that stands for the memory of decoding `s` and encoding `out` pixels. The shares come from measurements. */
const load = (s: Source, out = pixelsOf(s)): number => pixelsOf(s) * 0.35 + out * (s.info.video?.hdr ? 1.05 : 0.65);
const shrunk = (s: Source, short = Infinity): number => {
  const side = s.info.video ? Math.min(s.info.video.width, s.info.video.height) : 1;
  return pixelsOf(s) * Math.min(1, short / side) ** 2;
};
const input = (file: string, before: string[] = []): string[] => [...inputGuard(), ...before, "-i", file];

function requireVideo(source: Source): NonNullable<MediaInfo["video"]> {
  if (!source.info.video) throw new Error(`"${source.name}" has no picture.`);
  return source.info.video;
}

function requireAudio(source: Source): NonNullable<MediaInfo["audio"]> {
  if (!source.info.audio) throw new Error(`"${source.name}" has no sound.`);
  return source.info.audio;
}

/** Keeps the container when it is one we write, otherwise uses mp4. */
function formatOf(source: Source): VideoFormat {
  const ext = path.extname(source.file).slice(1).toLowerCase();
  const names = source.info.container.split(",");
  if (names.includes("mov")) return ext === "mov" ? "mov" : "mp4";
  if (names.includes("matroska")) return ext === "webm" ? "webm" : "mkv";
  return "mp4";
}

const muxer = (format: VideoFormat): string[] => (format === "mp4" || format === "mov" ? ["-movflags", "+faststart"] : []);

const encodeAudio = (format: VideoFormat, kbps = 160): string[] =>
  format === "webm" ? ["-c:a", "libopus", "-b:a", `${Math.min(kbps, 128)}k`] : ["-c:a", "aac", "-b:a", `${kbps}k`];

const audioFor = (source: Source, format: VideoFormat): string[] =>
  !source.info.audio ? [] : HOLDS[format].audio.includes(source.info.audio.codec) ? ["-c:a", "copy"] : encodeAudio(format);

const copyVideo = (source: Source, format: VideoFormat): string[] => [
  "-c:v", "copy",
  // Apple players need this tag for HEVC.
  ...(source.info.video?.codec === "hevc" && (format === "mp4" || format === "mov") ? ["-tag:v", "hvc1"] : []),
];

const STREAMS = ["-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn"];

/** `size` runs first so that everything after it works on fewer pixels. HDR is mapped to normal colours. */
function filters(source: Source, size: string[], after: string[] = []): string[] {
  const tonemap = source.info.video?.hdr
    ? ["zscale=t=linear:npl=203:p=bt709", "format=gbrpf32le", "tonemap=hable:desat=0", "zscale=t=bt709:m=bt709:r=tv"]
    : [];
  return ["-filter_threads", "1", "-vf", [...size, ...tonemap, "format=yuv420p", "setsar=1", ...after].join(",")];
}

/** Scales the shorter side down to `short`, never up. */
function shrink(source: Source, short?: number): string[] {
  const v = requireVideo(source);
  if (!short || Math.min(v.width, v.height) <= short) return ["scale=trunc(iw/2)*2:trunc(ih/2)*2"];
  return [v.width < v.height ? `scale=${even(short)}:-2` : `scale=-2:${even(short)}`];
}

export async function trim(config: ServerConfig, source: Source, o: { startSec: number; endSec?: number }): Promise<Plan> {
  const end = Math.min(o.endSec ?? source.info.durationSec, source.info.durationSec);
  if (o.startSec >= end) {
    throw new Error(`The start (${n(o.startSec)} s) must come before the end (${n(end)} s). "${source.name}" is ${n(source.info.durationSec)} s long.`);
  }
  const length = n(end - o.startSec);
  if (!source.info.video) {
    return {
      output: "audio.m4a",
      pixels: 0,
      steps: (_w, out) => [[...input(source.file, ["-ss", n(o.startSec)]), "-t", length, "-map", "0:a:0", "-c:a", "aac", "-b:a", "192k", out]],
    };
  }

  // A copy can only start on a keyframe. Anywhere else it would start early or with a frozen picture.
  let onKeyframe = o.startSec === 0;
  if (!onKeyframe) {
    const { packets } = await ffprobe<{ packets?: Array<{ pts_time?: string }> }>(config, source.file, [
      "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-read_intervals", `${n(o.startSec)}%+#1`,
    ]);
    const at = Number(packets?.[0]?.pts_time ?? NaN);
    onKeyframe = Math.abs(at - o.startSec) < 0.5 / (source.info.video.fps || 30);
  }
  const format = formatOf(source);
  if (onKeyframe && HOLDS[format].video.includes(source.info.video.codec)) {
    return {
      output: `video.${format}`,
      pixels: 0,
      note: "Cut without re-encoding, so the quality is unchanged. The end can be a few frames late.",
      steps: (_w, out) => [
        [...input(source.file, ["-ss", n(o.startSec)]), "-t", length, ...STREAMS, ...copyVideo(source, format), ...audioFor(source, format),
          "-avoid_negative_ts", "make_zero", ...muxer(format), out],
      ],
    };
  }
  return {
    output: "video.mp4",
    pixels: load(source),
    steps: (_w, out) => [
      [...input(source.file, ["-threads", String(config.ffmpegThreads), "-ss", n(o.startSec)]), "-t", length, ...STREAMS,
        ...filters(source, shrink(source)), ...x264Args(config.ffmpegThreads), ...(source.info.audio ? encodeAudio("mp4") : []), ...muxer("mp4"), out],
    ],
  };
}

/** Lowest video bitrate in kbit/s that still looks acceptable, by length of the shorter side. */
const MIN_KBPS: Array<[number, number]> = [[2160, 5000], [1440, 2600], [1080, 1500], [720, 700], [540, 400], [480, 300], [360, 180], [240, 90]];

export function compress(
  config: ServerConfig,
  source: Source,
  o: { quality?: "high" | "balanced" | "small"; targetSizeMB?: number; maxResolution?: number }
): Plan {
  const v = requireVideo(source);
  const threads = config.ffmpegThreads;
  const decode = ["-threads", String(threads)];
  if (!o.targetSizeMB) {
    const crf = { high: "20", balanced: "25", small: "30" }[o.quality ?? "balanced"];
    return {
      output: "video.mp4",
      pixels: load(source, shrunk(source, o.maxResolution)),
      originalBytes: source.info.sizeBytes,
      steps: (_w, out) => [
        [...input(source.file, decode), ...STREAMS, ...filters(source, shrink(source, o.maxResolution)), ...x264Args(threads, ["-crf", crf]),
          ...(source.info.audio ? encodeAudio("mp4", 128) : []), ...muxer("mp4"), out],
      ],
    };
  }

  if (source.info.sizeBytes <= o.targetSizeMB * 1e6 && !o.maxResolution) {
    throw new Error(`"${source.name}" is already smaller than ${o.targetSizeMB} MB (${n(source.info.sizeBytes / 1e6)} MB).`);
  }
  // 3% is kept back for the container and for the encoder missing its target slightly.
  const total = ((o.targetSizeMB * 8000) / source.info.durationSec) * 0.97;
  const audio = source.info.audio ? Math.round(Math.min(128, Math.max(32, total * 0.15))) : 0;
  const video = Math.floor(total - audio);
  const side = Math.min(v.width, v.height, o.maxResolution ?? Infinity);
  const lowest = MIN_KBPS[MIN_KBPS.length - 1][1];
  if (video < lowest) {
    const smallest = ((lowest + (audio ? 32 : 0)) * source.info.durationSec) / 8000 / 0.97;
    throw new Error(`${o.targetSizeMB} MB is too small for ${n(source.info.durationSec)} s of video. Use at least ${Math.ceil(smallest * 10) / 10} MB, or trim it first.`);
  }
  const fits = MIN_KBPS.find(([height, kbps]) => height <= side && video >= kbps);
  const needed = MIN_KBPS.find(([height]) => height <= side)?.[1] ?? 0;
  const short = video >= needed ? side : (fits?.[0] ?? side);
  const rate = ["-b:v", `${video}k`, "-maxrate", `${Math.round(video * 1.5)}k`, "-bufsize", `${video * 2}k`];
  const common = [...filters(source, shrink(source, short)), ...x264Args(threads, rate)];
  return {
    output: "video.mp4",
    pixels: load(source, shrunk(source, short)),
    note: short < side ? `Reduced to ${short}p so that it still looks good at ${o.targetSizeMB} MB.` : undefined,
    steps: (work, out) => {
      const log = ["-passlogfile", path.join(work, "pass")];
      return [
        [...input(source.file, decode), "-map", "0:v:0", ...common, "-pass", "1", ...log, "-an", "-f", "null", "-"],
        [...input(source.file, decode), ...STREAMS, ...common, "-pass", "2", ...log, ...(audio ? encodeAudio("mp4", audio) : []), ...muxer("mp4"), out],
      ];
    },
  };
}

export interface ResizeOptions {
  aspectRatio?: Aspect;
  width?: number;
  height?: number;
  fit?: "crop" | "pad";
  position?: "center" | "left" | "right" | "top" | "bottom";
  padColor?: string;
}

/** Filters and final size that turn `source` into the wanted shape without ever enlarging it. */
function reshape(source: Source, o: ResizeOptions): { size: [number, number]; filters: string[] } {
  const v = requireVideo(source);
  let [w, h] = o.aspectRatio ? STANDARD[o.aspectRatio] : [o.width, o.height];
  if (!w && !h) throw new Error("Pass aspectRatio, or width, height or both.");
  w ??= (h! * v.width) / v.height;
  h ??= (w * v.height) / v.width;
  const pad = o.fit === "pad";
  // The factor at which the source would be drawn. Above 1 it would be blown up, so the target gets smaller instead.
  const factor = pad ? Math.min(w / v.width, h / v.height) : Math.max(w / v.width, h / v.height);
  if (o.aspectRatio && factor > 1) [w, h] = [w / factor, h / factor];
  const size: [number, number] = [even(w), even(h)];
  const at = o.position ?? "center";
  const place = (axis: "x" | "y", outer: string, inner: string): string => {
    const [start, stop] = axis === "x" ? ["left", "right"] : ["top", "bottom"];
    return at === start ? "0" : at === stop ? `${outer}-${inner}` : `(${outer}-${inner})/2`;
  };
  return {
    size,
    filters: pad
      ? [
          `scale=${size.join(":")}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
          `pad=${size.join(":")}:${place("x", "ow", "iw")}:${place("y", "oh", "ih")}:color=0x${(o.padColor ?? "#000000").slice(1)}`,
        ]
      : [
          `scale=${size.join(":")}:force_original_aspect_ratio=increase:force_divisible_by=2`,
          `crop=${size.join(":")}:${place("x", "iw", "ow")}:${place("y", "ih", "oh")}`,
        ],
  };
}

export function resize(config: ServerConfig, source: Source, o: ResizeOptions): Plan {
  const shape = reshape(source, o);
  return {
    output: "video.mp4",
    pixels: load(source, shape.size[0] * shape.size[1]),
    steps: (_w, out) => [
      [...input(source.file, ["-threads", String(config.ffmpegThreads)]), ...STREAMS, ...filters(source, shape.filters),
        ...x264Args(config.ffmpegThreads, ["-crf", "20"]), ...audioFor(source, "mp4"), ...muxer("mp4"), out],
    ],
  };
}

export function convert(config: ServerConfig, source: Source, o: { format: VideoFormat | "gif"; width?: number; fps?: number }): Plan {
  const v = requireVideo(source);
  const threads = String(config.ffmpegThreads);
  if (o.format === "gif") {
    if (source.info.durationSec > MAX_GIF_SECONDS) {
      throw new Error(`A GIF can be up to ${MAX_GIF_SECONDS} s here and "${source.name}" is ${n(source.info.durationSec)} s. Trim it first.`);
    }
    const look = filters(source, [`fps=${n(Math.min(o.fps ?? 12, 25))}`, `scale=${even(Math.min(o.width ?? 480, v.width))}:-2`])[3];
    return {
      output: "video.gif",
      pixels: load(source),
      // Two runs: doing it in one keeps every frame in memory until the palette is ready.
      steps: (work, out) => {
        const palette = path.join(work, "palette.png");
        return [
          [...input(source.file, ["-threads", threads]), "-map", "0:v:0", "-vf", `${look},palettegen=stats_mode=diff`, palette],
          [...input(source.file, ["-threads", threads]), "-i", palette, "-filter_complex_threads", "1",
            "-lavfi", `[0:v:0]${look}[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=4`, "-an", out],
        ];
      },
    };
  }
  const format = o.format;
  const canCopy = HOLDS[format].video.includes(v.codec);
  const video = canCopy
    ? copyVideo(source, format)
    : [
        ...filters(source, shrink(source)),
        ...(format === "webm"
          ? ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-deadline", "good", "-cpu-used", "4", "-lag-in-frames", "10", "-threads", threads]
          : x264Args(config.ffmpegThreads)),
      ];
  return {
    output: `video.${format}`,
    pixels: canCopy ? 0 : load(source),
    note: canCopy ? "Only the container changed, so the picture is untouched." : undefined,
    steps: (_w, out) => [
      [...input(source.file, canCopy ? [] : ["-threads", threads]), ...STREAMS, ...video, ...audioFor(source, format), ...muxer(format), out],
    ],
  };
}

export function join(config: ServerConfig, sources: Source[], o: ResizeOptions): Plan {
  const total = sources.reduce((sum, s) => sum + s.info.durationSec, 0);
  if (total > config.maxVideoSeconds) {
    throw new Error(`Together the clips are ${Math.ceil(total / 60)} minutes long. The limit here is ${Math.round(config.maxVideoSeconds / 60)} minutes.`);
  }
  const first = requireVideo(sources[0]);
  for (const s of sources) requireVideo(s);
  const list = (work: string, files: string[]): string => {
    const file = path.join(work, "list.txt");
    fs.writeFileSync(file, files.map((f) => `file '${f.replaceAll("'", "'\\''")}'\n`).join(""));
    return file;
  };
  const concat = (file: string): string[] => [
    "-protocol_whitelist", "file,pipe", "-format_whitelist", "concat,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm", "-f", "concat", "-safe", "0", "-i", file,
  ];

  const format = formatOf(sources[0]);
  const same = !o.aspectRatio && !o.width && !o.height && HOLDS[format].video.includes(first.codec) && sources.every(
    (s) => s.info.video!.signature === first.signature && formatOf(s) === format && JSON.stringify(s.info.audio) === JSON.stringify(sources[0].info.audio)
  );
  if (same) {
    return {
      output: `video.${format}`,
      pixels: 0,
      note: "The clips match, so they were joined without re-encoding.",
      steps: (work, out) => [
        [...concat(list(work, sources.map((s) => s.file))), ...STREAMS, ...copyVideo(sources[0], format), ...audioFor(sources[0], format), ...muxer(format), out],
      ],
    };
  }

  const wanted = o.aspectRatio || o.width || o.height ? o : { width: first.width, height: first.height };
  const { size } = reshape(sources[0], { ...o, ...wanted });
  const fps = Math.min(60, Math.max(1, Math.round(first.fps) || 30));
  const withSound = sources.some((s) => s.info.audio);
  return {
    output: "video.mp4",
    pixels: Math.max(...sources.map((s) => load(s, size[0] * size[1]))),
    // One clip at a time into the same settings, then a copy. One run over all clips would open every decoder at once.
    steps: (work, out) => {
      const parts = sources.map((_, i) => path.join(work, `part-${i}.mkv`));
      return [
        ...sources.map((s, i) => [
          ...input(s.file, ["-threads", String(config.ffmpegThreads)]),
          ...(withSound && !s.info.audio ? ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"] : []),
          "-map", "0:v:0", ...(withSound ? ["-map", s.info.audio ? "0:a:0" : "1:a:0"] : []), "-sn", "-dn",
          ...filters(s, reshape(s, { width: size[0], height: size[1], fit: o.fit ?? "pad", position: o.position, padColor: o.padColor }).filters, [`fps=${fps}`]),
          ...x264Args(config.ffmpegThreads, ["-crf", "20"]),
          // Uncompressed sound in between, so there is no gap where two clips meet.
          ...(withSound ? ["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", "-af", "apad"] : []),
          "-t", n(s.info.durationSec), parts[i],
        ]),
        [...concat(list(work, parts)), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", ...(withSound ? encodeAudio("mp4") : []), ...muxer("mp4"), out],
      ];
    },
  };
}

export interface SoundOptions {
  mode: "replace" | "mix" | "remove";
  volume?: number;
  originalVolume?: number;
  startSec?: number;
  loop?: boolean;
  fadeOut?: boolean;
}

/** Changes the sound and copies the picture. */
export function changeAudio(source: Source, sound: Source | undefined, o: SoundOptions): Plan {
  requireVideo(source);
  const format = formatOf(source);
  const length = source.info.durationSec;
  const picture = HOLDS[format].video.includes(source.info.video!.codec) ? format : "mkv";
  const end = ["-t", n(length), ...muxer(picture)];
  if (o.mode === "remove") {
    return { output: `video.${picture}`, pixels: 0, steps: (_w, out) => [[...input(source.file), "-map", "0:v:0", ...copyVideo(source, picture), "-an", ...end, out]] };
  }
  if (!sound) throw new Error("Pass the audio file to use.");
  requireAudio(sound);
  if (!o.loop && (o.startSec ?? 0) >= sound.info.durationSec) {
    throw new Error(`"${sound.name}" is only ${n(sound.info.durationSec)} s long, so it cannot start at ${n(o.startSec ?? 0)} s.`);
  }
  const fade = Math.min(1, length / 4);
  const track = [
    `volume=${n(o.volume ?? 1)}`, "apad",
    ...(o.fadeOut === false ? [] : [`afade=t=out:st=${n(length - fade)}:d=${n(fade)}`]),
  ].join(",");
  const mix = o.mode === "mix" && source.info.audio;
  return {
    output: `video.${picture}`,
    pixels: 0,
    steps: (_w, out) => [
      [
        ...input(source.file),
        ...input(sound.file, [...(o.loop ? ["-stream_loop", "-1"] : []), "-ss", n(o.startSec ?? 0)]),
        "-filter_complex_threads", "1", "-filter_complex",
        mix
          ? `[1:a:0]${track}[new];[0:a:0]volume=${n(o.originalVolume ?? 1)},apad[old];[old][new]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[a]`
          : `[1:a:0]${track}[a]`,
        "-map", "0:v:0", "-map", "[a]", ...copyVideo(source, picture), ...encodeAudio(picture, 192), ...end, out,
      ],
    ],
  };
}

export interface CaptionOptions {
  size?: "small" | "medium" | "large";
  position?: "bottom" | "top";
}

export async function burnCaptions(config: ServerConfig, source: Source, subtitles: { file: string; name: string }, o: CaptionOptions): Promise<Plan> {
  const v = requireVideo(source);
  if (!/\.(srt|vtt|ass|ssa)$/i.test(subtitles.name)) throw new Error("Captions must be an .srt, .vtt or .ass file.");
  const { streams } = await ffprobe<{ streams?: unknown[] }>(config, subtitles.file, ["-show_entries", "stream=codec_name"], SUBTITLE_FORMATS).catch(() => ({ streams: [] }));
  if (!streams?.length) throw new Error(`"${subtitles.name}" is not a readable caption file.`);
  // Sizes are for a 288-line screen, the height FFmpeg gives converted captions. Upright video has less room per line.
  const points = { small: 14, medium: 18, large: 24 }[o.size ?? "medium"] * (v.width < v.height ? 0.55 : 1);
  const style = `Fontname=Inter,Fontsize=${n(points)},Outline=1,Shadow=0,MarginV=${v.width < v.height ? 40 : 18},Alignment=${o.position === "top" ? 6 : 2}`;
  const own = /\.(ass|ssa)$/i.test(subtitles.name);
  return {
    output: "video.mp4",
    pixels: load(source),
    steps: (work, out) => [
      // The filter opens its file with no format limits, so it only ever sees one we wrote.
      [...inputGuard(SUBTITLE_FORMATS), "-i", subtitles.file, "-map", "0:s:0", path.join(work, "captions.ass")],
      [...input(source.file, ["-threads", String(config.ffmpegThreads)]), ...STREAMS,
        ...filters(source, shrink(source), [`subtitles=captions.ass${own ? "" : `:force_style='${style}'`}`]),
        ...x264Args(config.ffmpegThreads, ["-crf", "20"]), ...audioFor(source, "mp4"), ...muxer("mp4"), out],
    ],
  };
}

export function extractAudio(source: Source, o: { format: "mp3" | "m4a" | "wav" }): Plan {
  const audio = requireAudio(source);
  const codec = {
    mp3: audio.codec === "mp3" ? ["copy"] : ["libmp3lame", "-q:a", "2"],
    m4a: audio.codec === "aac" ? ["copy"] : ["aac", "-b:a", "192k"],
    wav: ["pcm_s16le"],
  }[o.format];
  return {
    output: `audio.${o.format}`,
    pixels: 0,
    steps: (_w, out) => [[...input(source.file), "-map", "0:a:0", "-vn", "-c:a", ...codec, out]],
  };
}

export function extractFrames(source: Source, o: { timestampsSec?: number[]; everySec?: number; format?: "jpg" | "png"; maxWidth?: number }): Plan {
  const v = requireVideo(source);
  const length = source.info.durationSec;
  let times = o.timestampsSec ?? [];
  if (o.everySec) times = Array.from({ length: Math.min(MAX_FRAMES + 1, Math.ceil(length / o.everySec)) }, (_, i) => i * o.everySec!);
  if (!times.length) throw new Error("Pass timestampsSec or everySec.");
  if (times.length > MAX_FRAMES) throw new Error(`That is more than ${MAX_FRAMES} frames. Use a longer interval or trim the video first.`);
  const late = times.find((t) => t >= length);
  if (late !== undefined) throw new Error(`${n(late)} s is past the end: "${source.name}" is ${n(length)} s long.`);
  const format = o.format ?? "jpg";
  const width = Math.min(o.maxWidth ?? v.width, v.width);
  return {
    output: `frame_1.${format}`,
    pixels: load(source),
    frameTimes: times,
    // A jump to each frame, so nothing in between is decoded or kept.
    steps: (_w, out) =>
      times.map((t, i) => [
        ...input(source.file, ["-threads", "1", "-ss", n(t)]), "-map", "0:v:0", "-frames:v", "1",
        ...filters(source, [`scale=${even(width)}:-2`]), ...(format === "jpg" ? ["-q:v", "2"] : ["-pix_fmt", "rgb24"]),
        path.join(path.dirname(out), `frame_${i + 1}.${format}`),
      ]),
  };
}
