import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ChildProcess, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { ServerConfig } from "../config.js";
import { KeyframeArtifact, RenderJob, VideoMetadata } from "../types.js";
import { WorkspaceManager } from "../workspaces/manager.js";
import { resolveInsideRoot } from "../workspaces/safePath.js";
import { buildRenderCommand, BuildRenderCommandOptions, RenderCommandSpec } from "./engines.js";
import { MediaStorage } from "./storage.js";

const execFileAsync = promisify(execFile);

const SECRET_ENV_KEYS = new Set([
  "MCP_AUTH_TOKEN",
  "GITHUB_TOKEN",
  "S3_SECRET_ACCESS_KEY",
  "S3_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
]);

function buildSanitizedEnv(
  config: ServerConfig,
  extra: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!SECRET_ENV_KEYS.has(k) && k !== "NODE_OPTIONS") {
      env[k] = v;
    }
  }
  if (process.env.CHILD_NODE_OPTIONS) {
    env.NODE_OPTIONS = process.env.CHILD_NODE_OPTIONS;
  }
  env.FFMPEG_BIN = config.ffmpegBin;
  env.FFPROBE_BIN = config.ffprobeBin;
  env.FFMPEG_THREADS = String(config.ffmpegThreads);
  env.CHROMIUM_RENDERER_MAX_HEAP_MB = String(config.chromiumRendererMaxHeapMb);
  if (config.chromiumBin) {
    env.CHROMIUM_BIN = config.chromiumBin;
    env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = config.chromiumBin;
    env.REMOTION_CHROME_EXECUTABLE = config.chromiumBin;
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined) env[k] = v;
  }
  return env;
}

export interface StartRenderOptions extends BuildRenderCommandOptions {
  workspaceId: string;
  waitMs?: number;
}

export interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

interface QueuedRender {
  job: RenderJob;
  spec: RenderCommandSpec;
  workspaceRoot: string;
  resolveDone: () => void;
}

export class RenderJobManager {
  private readonly jobs = new Map<string, RenderJob>();
  private readonly processes = new Map<string, ChildProcess>();
  private readonly activeRenderIds = new Set<string>();
  private readonly queue: QueuedRender[] = [];

  constructor(
    private readonly config: ServerConfig,
    private readonly workspaces: WorkspaceManager,
    private readonly storage: MediaStorage
  ) {
    fs.mkdirSync(config.rendersDir, { recursive: true });
    this.loadExistingJobs();
  }

  private jobDir(jobId: string): string {
    return path.join(this.config.rendersDir, jobId);
  }

  private jobFile(jobId: string): string {
    return path.join(this.jobDir(jobId), "job.json");
  }

  private loadExistingJobs(): void {
    if (!fs.existsSync(this.config.rendersDir)) return;
    for (const entry of fs.readdirSync(this.config.rendersDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const f = this.jobFile(entry.name);
      if (!fs.existsSync(f)) continue;
      try {
        const job = JSON.parse(fs.readFileSync(f, "utf8")) as RenderJob;
        if (job.status === "running" || job.status === "queued") {
          job.status = "failed";
          job.error = "Server restarted before render finished.";
        }
        this.jobs.set(job.id, job);
      } catch {
        // Skip invalid job state
      }
    }
  }

  private persistJob(job: RenderJob): void {
    const dir = this.jobDir(job.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.jobFile(job.id), JSON.stringify(job, null, 2), "utf8");
  }

  public getJob(jobId: string): RenderJob {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new Error(`Render job "${jobId}" not found.`);
    }
    return job;
  }

  public listJobs(workspaceId?: string): RenderJob[] {
    const list = Array.from(this.jobs.values()).filter(
      (j) => !workspaceId || j.workspaceId === workspaceId
    );
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public getQueueStats(): { active: number; queued: number; maxConcurrent: number } {
    return {
      active: this.activeRenderIds.size,
      queued: this.queue.length,
      maxConcurrent: this.config.maxConcurrentRenders,
    };
  }

  public cancelJob(jobId: string): RenderJob {
    const job = this.getJob(jobId);
    if (job.status === "queued") {
      const idx = this.queue.findIndex((item) => item.job.id === jobId);
      if (idx !== -1) {
        const [removed] = this.queue.splice(idx, 1);
        job.status = "cancelled";
        job.completedAt = new Date().toISOString();
        this.persistJob(job);
        removed.resolveDone();
        return job;
      }
    }
    const proc = this.processes.get(jobId);
    if (proc && !proc.killed) {
      proc.kill("SIGTERM");
      setTimeout(() => {
        if (!proc.killed) proc.kill("SIGKILL");
      }, 3000).unref();
    }
    if (job.status === "running" || job.status === "queued") {
      job.status = "cancelled";
      job.completedAt = new Date().toISOString();
      this.persistJob(job);
    }
    return job;
  }

  public async startRender(options: StartRenderOptions): Promise<RenderJob> {
    const workspace = this.workspaces.getWorkspace(options.workspaceId);
    const jobId = `render-${crypto.randomBytes(4).toString("hex")}`;
    const mediaToken = crypto.randomBytes(16).toString("hex");
    const outDir = this.jobDir(jobId);
    fs.mkdirSync(path.join(outDir, "frames"), { recursive: true });

    const outputPath = path.join(outDir, "video.mp4");
    const spec = buildRenderCommand(this.config, workspace, options, outputPath);
    const httpUrls = this.storage.buildHttpUrls(jobId, mediaToken);

    const job: RenderJob = {
      id: jobId,
      workspaceId: workspace.id,
      engine: options.engine,
      status: "queued",
      createdAt: new Date().toISOString(),
      command: spec.displayCommand,
      outputPath,
      downloadUrl: httpUrls.downloadUrl,
      previewUrl: httpUrls.previewUrl,
      mediaToken,
      keyframes: [],
      logs: [],
    };
    this.jobs.set(jobId, job);
    this.persistJob(job);

    const completionPromise = new Promise<void>((resolveDone) => {
      this.queue.push({
        job,
        spec,
        workspaceRoot: workspace.rootDir,
        resolveDone,
      });
      this.drainQueue();
    });

    const waitMs = Math.min(Math.max(options.waitMs ?? 2000, 0), 60_000);
    if (waitMs > 0) {
      await Promise.race([
        completionPromise,
        new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
      ]);
    }

    return this.getJob(jobId);
  }

  private drainQueue(): void {
    while (
      this.activeRenderIds.size < this.config.maxConcurrentRenders &&
      this.queue.length > 0
    ) {
      const item = this.queue.shift()!;
      if (item.job.status === "cancelled") {
        item.resolveDone();
        continue;
      }

      item.job.status = "running";
      item.job.startedAt = new Date().toISOString();
      this.persistJob(item.job);
      this.activeRenderIds.add(item.job.id);

      void this.executeRenderProcess(item.job, item.spec, item.workspaceRoot).finally(() => {
        this.activeRenderIds.delete(item.job.id);
        item.resolveDone();
        this.drainQueue();
      });
    }
  }

  private appendLog(job: RenderJob, chunk: string): void {
    const lines = chunk.split(/\r?\n/).filter((l) => l.length > 0);
    for (const line of lines) {
      job.logs.push(line);
      if (job.logs.length > 200) {
        job.logs.shift();
      }
    }
  }

  private async executeRenderProcess(
    job: RenderJob,
    spec: { bin: string; args: string[]; cwd: string },
    workspaceRoot: string
  ): Promise<void> {
    return new Promise((resolve) => {
      const child = spawn(spec.bin, spec.args, {
        cwd: spec.cwd,
        env: buildSanitizedEnv(this.config, {
          OUTPUT_VIDEO_PATH: job.outputPath,
          WORKSPACE_ROOT: workspaceRoot,
          VIDEO_JOB_ID: job.id,
        }),
        stdio: ["ignore", "pipe", "pipe"],
      });

      this.processes.set(job.id, child);

      const timer = setTimeout(() => {
        if (!child.killed) {
          this.appendLog(job, `[timeout] Render exceeded ${this.config.renderTimeoutMs}ms; terminating.`);
          child.kill("SIGTERM");
        }
      }, this.config.renderTimeoutMs);

      child.stdout?.on("data", (buf: Buffer) => this.appendLog(job, buf.toString("utf8")));
      child.stderr?.on("data", (buf: Buffer) => this.appendLog(job, buf.toString("utf8")));

      child.on("error", (err) => {
        clearTimeout(timer);
        this.processes.delete(job.id);
        job.status = "failed";
        job.error = err.message;
        job.completedAt = new Date().toISOString();
        this.persistJob(job);
        resolve();
      });

      child.on("close", async (code) => {
        clearTimeout(timer);
        this.processes.delete(job.id);

        if (job.status === "cancelled") {
          resolve();
          return;
        }

        if (code !== 0) {
          job.status = "failed";
          job.error = `Render command exited with status ${code ?? "unknown"}.`;
          job.completedAt = new Date().toISOString();
          this.persistJob(job);
          resolve();
          return;
        }

        if (!fs.existsSync(job.outputPath)) {
          // Check common fallback output path inside videoDir (`out.mp4`)
          const fallback = path.join(spec.cwd, "out.mp4");
          if (fs.existsSync(fallback)) {
            fs.copyFileSync(fallback, job.outputPath);
          } else {
            job.status = "failed";
            job.error = `Render succeeded (exit 0) but output file was not found at ${job.outputPath}.`;
            job.completedAt = new Date().toISOString();
            this.persistJob(job);
            resolve();
            return;
          }
        }

        try {
          job.metadata = await this.probeVideo(job.outputPath);
          job.keyframes = await this.extractDefaultKeyframes(job);
          if (this.storage.isCloudUploadEnabled()) {
            job.cloudUrl = await this.storage.uploadVideo(job.id, job.outputPath);
          }
          job.status = "completed";
        } catch (err) {
          // Even if ffprobe/keyframes/upload partially fails, keep completed video if present
          const msg = err instanceof Error ? err.message : String(err);
          this.appendLog(job, `[post-process warning] ${msg}`);
          if (!job.metadata && fs.existsSync(job.outputPath)) {
            job.metadata = { sizeBytes: fs.statSync(job.outputPath).size };
          }
          job.status = "completed";
        }

        job.completedAt = new Date().toISOString();
        this.persistJob(job);
        resolve();
      });
    });
  }

  public async probeVideo(filePath: string): Promise<VideoMetadata> {
    const stat = fs.statSync(filePath);
    try {
      const { stdout } = await execFileAsync(
        this.config.ffprobeBin,
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=width,height,codec_name,r_frame_rate:format=duration",
          "-of",
          "json",
          filePath,
        ],
        { timeout: 15_000 }
      );
      const parsed = JSON.parse(stdout) as {
        streams?: Array<{
          width?: number;
          height?: number;
          codec_name?: string;
          r_frame_rate?: string;
        }>;
        format?: { duration?: string };
      };
      const stream = parsed.streams?.[0];
      let fps: number | undefined;
      if (stream?.r_frame_rate && stream.r_frame_rate.includes("/")) {
        const [num, den] = stream.r_frame_rate.split("/").map(Number);
        if (num && den) fps = Math.round((num / den) * 100) / 100;
      }
      return {
        width: stream?.width,
        height: stream?.height,
        codec: stream?.codec_name,
        fps,
        durationSec: parsed.format?.duration ? Number(parsed.format.duration) : undefined,
        sizeBytes: stat.size,
      };
    } catch {
      return { sizeBytes: stat.size };
    }
  }

  private async extractDefaultKeyframes(job: RenderJob): Promise<KeyframeArtifact[]> {
    const duration = job.metadata?.durationSec ?? 4;
    const fractions = [0.1, 0.35, 0.65, 0.9];
    const timestamps = fractions.map((f) =>
      Math.max(0, Math.min(Math.max(0, duration - 0.05), Number((duration * f).toFixed(2))))
    );
    return this.extractKeyframes(job.id, timestamps);
  }

  public async extractKeyframes(
    jobId: string,
    timestampsSec: number[]
  ): Promise<KeyframeArtifact[]> {
    const job = this.getJob(jobId);
    if (!fs.existsSync(job.outputPath)) {
      throw new Error(`Rendered video file not found for job "${jobId}".`);
    }

    const framesDir = path.join(this.jobDir(jobId), "frames");
    fs.mkdirSync(framesDir, { recursive: true });
    const httpUrls = this.storage.buildHttpUrls(job.id, job.mediaToken);
    const artifacts: KeyframeArtifact[] = [];

    for (let i = 0; i < timestampsSec.length; i++) {
      const ts = Math.max(0, Number(timestampsSec[i].toFixed(2)));
      const filename = `frame_${i + 1}_${String(ts).replace(".", "_")}s.png`;
      const outFile = path.join(framesDir, filename);

      try {
        await execFileAsync(
          this.config.ffmpegBin,
          [
            "-y",
            "-threads",
            String(this.config.ffmpegThreads),
            "-ss",
            String(ts),
            "-i",
            job.outputPath,
            "-frames:v",
            "1",
            "-vf",
            "scale='min(960,iw)':-2",
            outFile,
          ],
          { timeout: 20_000 }
        );
        if (fs.existsSync(outFile)) {
          artifacts.push({
            timestampSec: ts,
            filename,
            localPath: outFile,
            url: httpUrls.frameUrl(filename),
          });
        }
      } catch {
        // Ignore single frame extraction failures (e.g. timestamp slightly past EOF)
      }
    }

    return artifacts;
  }

  public async runWorkspaceCommand(
    workspaceId: string,
    command: string,
    cwdSubdir = "video",
    timeoutMs?: number
  ): Promise<CommandResult> {
    const workspace = this.workspaces.getWorkspace(workspaceId);
    const cwd = resolveInsideRoot(workspace.rootDir, cwdSubdir);
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new Error(`Working directory "${cwdSubdir}" does not exist in workspace "${workspaceId}".`);
    }

    const effectiveTimeout = Math.min(timeoutMs ?? this.config.commandTimeoutMs, 600_000);

    return new Promise((resolve, reject) => {
      const child = spawn("/bin/sh", ["-lc", command], {
        cwd,
        env: buildSanitizedEnv(this.config, {
          WORKSPACE_ROOT: workspace.rootDir,
        }),
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const maxBuf = 256 * 1024;

      child.stdout?.on("data", (buf: Buffer) => {
        if (stdout.length < maxBuf) stdout += buf.toString("utf8");
      });
      child.stderr?.on("data", (buf: Buffer) => {
        if (stderr.length < maxBuf) stderr += buf.toString("utf8");
      });

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, effectiveTimeout);

      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code, timedOut, stdout, stderr });
      });
    });
  }
}
