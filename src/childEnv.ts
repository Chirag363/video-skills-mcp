import fs from "node:fs";
import path from "node:path";
import { ServerConfig } from "./config.js";

// An allowlist, so a secret added to the server later is not passed on by accident.
const PASS_THROUGH = [
  "PATH", "HOME", "USER", "LANG", "LC_ALL", "TZ", "TMPDIR", "SHELL",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
  "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "FONTCONFIG_PATH", "PLAYWRIGHT_BROWSERS_PATH",
];

const LEAN_FFMPEG = path.join(import.meta.dirname, "../scripts/ffmpeg-lean.sh");

/** Environment for every process this server starts: no server secrets, no inherited NODE_OPTIONS. */
export function childEnv(
  config: ServerConfig,
  extra: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  const ffmpeg = absoluteBin(config.ffmpegBin);
  const env: NodeJS.ProcessEnv = {
    DO_NOT_TRACK: "1",
    DISABLE_TELEMETRY: "1",
    HYPERFRAMES_NO_TELEMETRY: "1",
    HYPERFRAMES_NO_UPDATE_CHECK: "1",
    HYPERFRAMES_NO_AUTO_INSTALL: "1",
    HYPERFRAMES_NO_WARM_CHECK: "1", // `check` would leave a process running for 5 minutes
    HYPERFRAMES_FFMPEG_PATH: process.platform === "win32" ? ffmpeg : LEAN_FFMPEG,
    REAL_FFMPEG: ffmpeg,
    PRODUCER_LOW_MEMORY_MODE: "true",
    // Long videos are drawn in parts with a new browser for each, so memory does not grow with length.
    HF_SEGMENTED_CAPTURE: "true",
    HF_SEGMENTED_MIN_SECONDS: "20",
    HF_SEGMENT_FRAMES: String(config.renderSegmentFrames),
    HF_SEGMENT_BROWSER_RECYCLE: "1",
    RENDER_SEGMENT_FRAMES: String(config.renderSegmentFrames),
    HYPERFRAMES_FFPROBE_PATH: absoluteBin(config.ffprobeBin),
    PRODUCER_RESTRICT_PAGE_NETWORK: config.restrictPageNetwork ? "1" : "0",
    FFMPEG_BIN: config.ffmpegBin,
    FFPROBE_BIN: config.ffprobeBin,
    FFMPEG_THREADS: String(config.ffmpegThreads),
    CHROMIUM_RENDERER_MAX_HEAP_MB: String(config.chromiumRendererMaxHeapMb),
    CHROMIUM_BIN: config.chromiumBin,
    CHROME_PATH: config.chromiumBin,
    HYPERFRAMES_BROWSER_PATH: config.chromiumBin,
    REMOTION_CHROME_EXECUTABLE: config.chromiumBin,
    NODE_OPTIONS: process.env.CHILD_NODE_OPTIONS,
  };
  for (const key of PASS_THROUGH) env[key] = process.env[key];
  Object.assign(env, extra);
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return env;
}

function absoluteBin(bin: string): string | undefined {
  if (path.isAbsolute(bin)) return bin;
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((dir) => path.join(dir, bin))
    .find((candidate) => fs.existsSync(candidate));
}
