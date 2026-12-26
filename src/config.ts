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
  /** Set only when clients can really reach this address; links are left out of results otherwise. */
  publicBaseUrl?: string;
  authToken?: string;
  /** Lines of `<agent> <sha256 of key>`; each agent gets its own data folder. */
  keysFile?: string;
  statelessHttp: boolean;
  dataDir: string;
  skillsDir: string;
  workspacesDir: string;
  rendersDir: string;
  githubToken?: string;
  ffmpegBin: string;
  ffprobeBin: string;
  chromiumBin?: string;
  bundledSkillsDir?: string;
  /** Shell commands and engines that run workspace code. Includes installing skills. */
  allowUnsafeTools: boolean;
  /** Let clients install skills. */
  allowSkillInstall: boolean;
  /** Catalog presets the operator wants installed at startup. */
  preinstallSkills: string[];
  /** Ready-made Remotion packages to link into new projects. */
  remotionDir?: string;
  /** Local folders as repo or skill sources. Only for stdio, where the client is already on this machine. */
  allowLocalSources: boolean;
  restrictPageNetwork: boolean;
  /** 0 keeps files forever. */
  retentionMs: number;
  maxDataBytes: number;
  /** From a URL. */
  maxAssetDownloadBytes: number;
  maxUploadBytes: number;
  maxVideoSeconds: number;
  maxVideoPixels: number;
  /** Wait for free memory before starting a job. */
  memoryCheck: boolean;
  /** Restart the browser after this many frames. */
  renderSegmentFrames: number;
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

function parseNonNegative(value: string | undefined, fallback: number): number {
  return value?.trim() === "0" ? 0 : parseNumber(value, fallback);
}

function detectChromiumBinary(): string | undefined {
  if (process.env.CHROMIUM_BIN) return process.env.CHROMIUM_BIN;
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const candidates = [
    "/opt/browsers/headless-shell",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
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
  const host = process.env.HOST || "127.0.0.1";
  const port = portOverride ?? parseNumber(process.env.PORT, 3333);
  const publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "") || undefined;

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
    keysFile: process.env.MCP_KEYS_FILE?.trim() || undefined,
    statelessHttp: parseBool(process.env.MCP_STATELESS, false),
    dataDir,
    skillsDir,
    workspacesDir,
    rendersDir,
    githubToken: process.env.GITHUB_TOKEN?.trim() || undefined,
    ffmpegBin: process.env.FFMPEG_BIN?.trim() || "ffmpeg",
    ffprobeBin: process.env.FFPROBE_BIN?.trim() || "ffprobe",
    chromiumBin: detectChromiumBinary(),
    bundledSkillsDir: process.env.BUNDLED_SKILLS_DIR?.trim() || undefined,
    allowUnsafeTools: parseBool(process.env.ALLOW_UNSAFE_TOOLS, false),
    allowSkillInstall: parseBool(process.env.ALLOW_SKILL_INSTALL, parseBool(process.env.ALLOW_UNSAFE_TOOLS, false)),
    preinstallSkills: (process.env.PREINSTALL_SKILLS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    remotionDir: process.env.REMOTION_DIR?.trim() || undefined,
    allowLocalSources: transport === "stdio",
    restrictPageNetwork: parseBool(process.env.RESTRICT_PAGE_NETWORK, true),
    retentionMs: parseNonNegative(process.env.RETENTION_HOURS, transport === "http" ? 168 : 0) * 3_600_000,
    maxDataBytes: parseNumber(process.env.MAX_DATA_GB, 10) * 1024 ** 3,
    maxAssetDownloadBytes: parseNumber(process.env.MAX_ASSET_DOWNLOAD_MB, 500) * 1024 * 1024,
    maxUploadBytes: parseNumber(process.env.MAX_UPLOAD_MB, 2048) * 1024 * 1024,
    maxVideoSeconds: parseNumber(process.env.MAX_VIDEO_MINUTES, 120) * 60,
    maxVideoPixels: parseNumber(process.env.MAX_VIDEO_MEGAPIXELS, 9) * 1e6,
    memoryCheck: parseBool(process.env.MEMORY_CHECK, true),
    renderSegmentFrames: Math.max(30, Math.floor(parseNumber(process.env.RENDER_SEGMENT_FRAMES, 300))),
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

const MIN_KEY_LENGTH = 16;

/** HTTP clients can drive renders and read files, so an open HTTP server is never a valid setup. */
export function assertSafeToServe(config: ServerConfig): void {
  if (config.transport !== "http") return;
  if (!config.authToken && !config.keysFile) {
    throw new Error("HTTP needs authentication: set MCP_AUTH_TOKEN, or MCP_KEYS_FILE for one key per agent.");
  }
  if (config.authToken && config.authToken.length < MIN_KEY_LENGTH) {
    throw new Error(`MCP_AUTH_TOKEN must have at least ${MIN_KEY_LENGTH} characters.`);
  }
  if (config.keysFile && config.allowUnsafeTools) {
    throw new Error(
      "ALLOW_UNSAFE_TOOLS gives a shell that can read every agent's files. Use it with a single MCP_AUTH_TOKEN, not MCP_KEYS_FILE."
    );
  }
}

/** The same settings with a separate data folder for one agent. */
export function configForAgent(config: ServerConfig, agent: string): ServerConfig {
  const dataDir = path.join(config.dataDir, "agents", agent);
  return {
    ...config,
    dataDir,
    workspacesDir: path.join(dataDir, "workspaces"),
    rendersDir: path.join(dataDir, "renders"),
  };
}

export function ensureDataDirs(config: ServerConfig): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.skillsDir, { recursive: true });
  fs.mkdirSync(config.workspacesDir, { recursive: true });
  fs.mkdirSync(config.rendersDir, { recursive: true });
}
