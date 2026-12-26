import path from "node:path";
import fs from "node:fs";

export type TransportMode = "stdio" | "http";

export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicBaseUrl?: string;
  signedUrlTtlSeconds: number;
  forcePathStyle: boolean;
}

export interface ServerConfig {
  transport: TransportMode;
  host: string;
  port: number;
  publicBaseUrl: string;
  authToken?: string;
  statelessHttp: boolean;
  dataDir: string;
  skillsDir: string;
  workspacesDir: string;
  rendersDir: string;
  githubToken?: string;
  ffmpegBin: string;
  ffprobeBin: string;
  chromiumBin?: string;
  maxAssetDownloadBytes: number;
  commandTimeoutMs: number;
  renderTimeoutMs: number;
  maxConcurrentRenders: number;
  remotionConcurrency: number;
  ffmpegThreads: number;
  chromiumRendererMaxHeapMb: number;
  sessionIdleTtlMs: number;
  maxHttpSessions: number;
  s3?: S3StorageConfig;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function parseNumber(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function detectChromiumBinary(): string | undefined {
  if (process.env.CHROMIUM_BIN) return process.env.CHROMIUM_BIN;
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const candidates = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

export function loadConfig(argv: string[] = process.argv.slice(2)): ServerConfig {
  let transportOverride: TransportMode | undefined;
  let portOverride: number | undefined;
  let dataDirOverride: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--transport" || arg === "-t") && argv[i + 1]) {
      const val = argv[++i];
      if (val === "stdio" || val === "http") {
        transportOverride = val;
      }
    } else if ((arg === "--port" || arg === "-p") && argv[i + 1]) {
      portOverride = parseNumber(argv[++i], 3333);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDirOverride = argv[++i];
    }
  }

  const envTransport = process.env.MCP_TRANSPORT === "stdio" ? "stdio" : "http";
  const transport: TransportMode = transportOverride ?? envTransport;
  const host = process.env.HOST || "0.0.0.0";
  const port = portOverride ?? parseNumber(process.env.PORT, 3333);
  const publicBaseUrl = (
    process.env.PUBLIC_BASE_URL || `http://localhost:${port}`
  ).replace(/\/+$/, "");

  const dataDir = path.resolve(
    dataDirOverride || process.env.VIDEO_SKILLS_DATA_DIR || path.join(process.cwd(), "data")
  );
  const skillsDir = path.join(dataDir, "skills");
  const workspacesDir = path.join(dataDir, "workspaces");
  const rendersDir = path.join(dataDir, "renders");

  const s3Bucket = process.env.S3_BUCKET?.trim();
  const s3: S3StorageConfig | undefined = s3Bucket
    ? {
        bucket: s3Bucket,
        region: process.env.S3_REGION?.trim() || "auto",
        endpoint: process.env.S3_ENDPOINT?.trim() || undefined,
        accessKeyId: process.env.S3_ACCESS_KEY_ID?.trim() || undefined,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY?.trim() || undefined,
        publicBaseUrl: process.env.S3_PUBLIC_BASE_URL?.trim()?.replace(/\/+$/, "") || undefined,
        signedUrlTtlSeconds: parseNumber(process.env.S3_SIGNED_URL_TTL_SECONDS, 86400),
        forcePathStyle: parseBool(process.env.S3_FORCE_PATH_STYLE, Boolean(process.env.S3_ENDPOINT)),
      }
    : undefined;

  return {
    transport,
    host,
    port,
    publicBaseUrl,
    authToken: process.env.MCP_AUTH_TOKEN?.trim() || undefined,
    statelessHttp: parseBool(process.env.MCP_STATELESS, false),
    dataDir,
    skillsDir,
    workspacesDir,
    rendersDir,
    githubToken: process.env.GITHUB_TOKEN?.trim() || undefined,
    ffmpegBin: process.env.FFMPEG_BIN?.trim() || "ffmpeg",
    ffprobeBin: process.env.FFPROBE_BIN?.trim() || "ffprobe",
    chromiumBin: detectChromiumBinary(),
    maxAssetDownloadBytes: parseNumber(process.env.MAX_ASSET_DOWNLOAD_MB, 50) * 1024 * 1024,
    commandTimeoutMs: parseNumber(process.env.COMMAND_TIMEOUT_MS, 300_000),
    renderTimeoutMs: parseNumber(process.env.RENDER_TIMEOUT_MS, 600_000),
    maxConcurrentRenders: Math.max(1, Math.floor(parseNumber(process.env.MAX_CONCURRENT_RENDERS, 1))),
    remotionConcurrency: Math.max(1, Math.floor(parseNumber(process.env.REMOTION_CONCURRENCY, 1))),
    ffmpegThreads: Math.max(1, Math.floor(parseNumber(process.env.FFMPEG_THREADS, 2))),
    chromiumRendererMaxHeapMb: Math.max(
      128,
      Math.floor(parseNumber(process.env.CHROMIUM_RENDERER_MAX_HEAP_MB, 512))
    ),
    sessionIdleTtlMs: Math.max(100, Math.floor(parseNumber(process.env.MCP_SESSION_IDLE_TTL_MS, 1_800_000))),
    maxHttpSessions: Math.max(1, Math.floor(parseNumber(process.env.MCP_MAX_SESSIONS, 50))),
    s3,
  };
}

export function ensureDataDirs(config: ServerConfig): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.skillsDir, { recursive: true });
  fs.mkdirSync(config.workspacesDir, { recursive: true });
  fs.mkdirSync(config.rendersDir, { recursive: true });
}
