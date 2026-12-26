import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { childEnv } from "../childEnv.js";
import { ServerConfig } from "../config.js";
import { inputGuard } from "../ffmpeg.js";
import { changeAudio, Plan, Source } from "../media/operations.js";
import { assertWithinLimits, probeMedia } from "../media/probe.js";
import { memoryStatus } from "../memory.js";
import { runProcess, RunResult } from "../process.js";
import { AudioTrack, KeyframeArtifact, RenderJob, VideoEngine, VideoMetadata } from "../types.js";
import { WorkspaceManager } from "../workspaces/manager.js";
import { resolveIdDir, resolveInsideRoot } from "../workspaces/safePath.js";
import {
  buildRenderCommand,
  BuildRenderCommandOptions,
  copyForOfflineCheck,
  hyperframesCli,
  RenderCommandSpec,
  resolveDimensions,
  resolveProjectDir,
  syncProjectAssets,
} from "./engines.js";
import { RenderSlots } from "./slots.js";
import { MediaStorage } from "./storage.js";

const MAX_COMMAND_OUTPUT = 256 * 1024;
const JOB_ID = /^render-[0-9a-f]{16}$/;

/** Measured peaks in MB, rounded up: a fixed part and a part per megapixel of the frame. */
const NEED: Partial<Record<VideoEngine | "copy" | "encode", [fixed: number, perMegapixel: number]>> = {
  "html-playwright": [300, 100],
  hyperframes: [400, 100],
  remotion: [450, 100],
  encode: [60, 110],
  copy: [50, 0],
};

export interface StartRenderOptions extends BuildRenderCommandOptions {
  workspaceId: string;
  waitMs?: number;
  audio?: AudioTrack;
}

export interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

interface NewJob {
  workspaceId: string;
  engine: VideoEngine;
  operation?: string;
  command: string;
  output: string;
  note?: string;
  waitMs?: number;
  needMb: number;
}

export function createSlots(config: ServerConfig): RenderSlots {
  return new RenderSlots({
    max: config.maxConcurrentRenders,
    maxWaitMs: config.renderTimeoutMs,
    memory: config.memoryCheck ? memoryStatus : undefined,
  });
}

function needMb(kind: keyof typeof NEED, pixels: number): number {
  const [fixed, perMegapixel] = NEED[kind] ?? [0, 0];
  return Math.round(fixed + (perMegapixel * pixels) / 1e6);
}

export class RenderJobManager {
  /** Only jobs that are queued or running. Finished ones are read from disk when someone asks. */
  private readonly active = new Map<string, { job: RenderJob; cancel: AbortController }>();

  constructor(
    private readonly config: ServerConfig,
    private readonly workspaces: WorkspaceManager,
    private readonly storage: MediaStorage,
    private readonly slots = createSlots(config)
  ) {
    fs.mkdirSync(config.rendersDir, { recursive: true });
  }

  private jobDir(jobId: string): string {
    return resolveIdDir(this.config.rendersDir, jobId);
  }

  private readJob(jobId: string): RenderJob | undefined {
    try {
      const job = JSON.parse(fs.readFileSync(path.join(this.jobDir(jobId), "job.json"), "utf8")) as RenderJob;
      if (job.status === "running" || job.status === "queued") {
        job.status = "failed";
        job.error = "Server restarted before render finished.";
      }
      return job;
    } catch {
      return undefined;
    }
  }

  private persistJob(job: RenderJob): void {
    const dir = this.jobDir(job.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(job, null, 2), "utf8");
  }

  public findJob(jobId: string): RenderJob | undefined {
    if (!JOB_ID.test(jobId)) return undefined;
    return this.active.get(jobId)?.job ?? this.readJob(jobId);
  }

  public getJob(jobId: string): RenderJob {
    const job = this.findJob(jobId);
    if (!job) {
      throw new Error(`Render job "${jobId}" not found.`);
    }
    return job;
  }

  private jobIds(): string[] {
    return fs.existsSync(this.config.rendersDir) ? fs.readdirSync(this.config.rendersDir).filter((id) => JOB_ID.test(id)) : [];
  }

  public countJobs(): number {
    return this.jobIds().length;
  }

  public listJobs(workspaceId?: string): RenderJob[] {
    return this.jobIds()
      .flatMap((id) => this.findJob(id) ?? [])
      .filter((j) => !workspaceId || j.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public getQueueStats(): ReturnType<RenderSlots["stats"]> {
    return this.slots.stats();
  }

  public isWorkspaceBusy(workspaceId: string): boolean {
    return [...this.active.values()].some(({ job }) => job.workspaceId === workspaceId);
  }

  /** Forgets a finished job and deletes its files. */
  public deleteJob(jobId: string): boolean {
    if (this.active.has(jobId) || !this.findJob(jobId)) return false;
    fs.rmSync(this.jobDir(jobId), { recursive: true, force: true });
    return true;
  }

  public cancelJob(jobId: string): RenderJob {
    const running = this.active.get(jobId);
    if (running) {
      this.finish(running.job, "cancelled");
      running.cancel.abort();
    }
    return running?.job ?? this.getJob(jobId);
  }

  /** Queues work that writes `job.outputPath`. */
  private async startJob(options: NewJob, work: (job: RenderJob, signal: AbortSignal) => Promise<void>): Promise<RenderJob> {
    this.slots.assertPossible(options.needMb);
    const id = `render-${crypto.randomBytes(8).toString("hex")}`;
    const mediaToken = crypto.randomBytes(16).toString("hex");
    const httpUrls = this.storage.buildHttpUrls(id, mediaToken, options.output);
    const job: RenderJob = {
      id,
      workspaceId: options.workspaceId,
      engine: options.engine,
      operation: options.operation,
      status: "queued",
      createdAt: new Date().toISOString(),
      command: options.command,
      outputPath: path.join(this.jobDir(id), options.output),
      downloadPath: `/media/${id}/${options.output}`,
      downloadUrl: httpUrls?.downloadUrl,
      previewUrl: httpUrls?.previewUrl,
      mediaToken,
      keyframes: [],
      logs: [],
      note: options.note,
    };
    const cancel = new AbortController();
    this.active.set(id, { job, cancel });
    this.persistJob(job);

    const done = this.slots
      .run(async () => {
        job.status = "running";
        job.startedAt = new Date().toISOString();
        this.persistJob(job);
        await work(job, cancel.signal);
        if (cancel.signal.aborted) return;
        try {
          job.cloudUrl = await this.storage.uploadFile(job.id, job.outputPath);
        } catch (err) {
          this.appendLog(job, `[upload warning] ${err instanceof Error ? err.message : String(err)}`);
        }
        this.finish(job, "completed");
      }, options.needMb, cancel.signal)
      .catch((err: unknown) => this.finish(job, "failed", err instanceof Error ? err.message : String(err)))
      .finally(() => this.active.delete(id));

    const waitMs = Math.min(Math.max(options.waitMs ?? 2000, 0), 60_000);
    if (waitMs > 0) {
      await Promise.race([done, new Promise<void>((resolve) => setTimeout(resolve, waitMs))]);
    }
    return job;
  }

  public async startRender(options: StartRenderOptions): Promise<RenderJob> {
    const workspace = this.workspaces.getWorkspace(options.workspaceId);
    this.workspaces.assertQuota();
    const sound = options.audio && (await this.source(options.workspaceId, options.audio.path));
    const { width, height } = resolveDimensions(workspace.brief.aspectRatio, options.width, options.height);
    // Built once now so that a mistake is reported at once, and again with the real output path.
    const spec = buildRenderCommand(this.config, workspace, options, "video.mp4");
    return this.startJob(
      {
        workspaceId: workspace.id,
        engine: options.engine,
        command: spec.displayCommand,
        output: "video.mp4",
        waitMs: options.waitMs,
        needMb: needMb(options.engine, options.quality === "draft" ? (width * height) / 4 : width * height),
      },
      (job, signal) =>
        this.render(job, buildRenderCommand(this.config, workspace, options, job.outputPath), workspace.rootDir, signal, sound && { ...options.audio!, source: sound })
    );
  }

  /** A media file from the workspace, or the result of an earlier job, checked against the limits. */
  public async source(workspaceId: string, input: string): Promise<Source> {
    const file = this.resolveInput(workspaceId, input);
    const name = JOB_ID.test(input) ? input : path.basename(input);
    const info = await probeMedia(this.config, file);
    assertWithinLimits(this.config, name, info);
    return { file, name, info };
  }

  public resolveInput(workspaceId: string, input: string): string {
    if (JOB_ID.test(input)) {
      const job = this.getJob(input);
      if (job.status !== "completed") throw new Error(`Job "${input}" has no result yet (${job.status}).`);
      return job.outputPath;
    }
    const file = resolveInsideRoot(this.workspaces.getWorkspace(workspaceId).rootDir, input);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`File not found in workspace: "${input}"`);
    return file;
  }

  /** Runs a processing plan as a job in the same queue as renders. */
  public async startProcessing(workspaceId: string, operation: string, plan: Plan, waitMs?: number): Promise<RenderJob> {
    this.workspaces.assertQuota();
    return this.startJob(
      {
        workspaceId,
        engine: "ffmpeg",
        operation,
        command: operation,
        output: plan.output,
        note: plan.note,
        waitMs,
        needMb: needMb(plan.pixels ? "encode" : "copy", plan.pixels),
      },
      async (job, signal) => {
        await this.runPlan(job, plan, job.outputPath, signal);
        if (signal.aborted) return;
        if (plan.frameTimes) {
          const urls = this.storage.buildHttpUrls(job.id, job.mediaToken, plan.output);
          job.keyframes = plan.frameTimes.map((timestampSec, i) => {
            const filename = `frame_${i + 1}${path.extname(plan.output)}`;
            return { timestampSec, filename, localPath: path.join(this.jobDir(job.id), filename), url: urls?.frameUrl(filename) };
          });
        }
        job.metadata = await this.probeVideo(job.outputPath);
        if (plan.originalBytes && job.metadata.sizeBytes >= plan.originalBytes) {
          job.note = "This is not smaller than the original, which is already well compressed. Keep the original, or use a lower quality or a target size.";
        }
      }
    );
  }

  private async runPlan(job: RenderJob, plan: Plan, output: string, signal: AbortSignal): Promise<void> {
    const work = path.join(this.jobDir(job.id), "work");
    fs.mkdirSync(work, { recursive: true });
    try {
      for (const args of plan.steps(work, output)) {
        const result = await this.run(job, this.config.ffmpegBin, ["-nostdin", "-y", "-loglevel", "error", ...args], work, signal);
        if (signal.aborted) return;
        if (result.timedOut) throw new Error(`Processing took longer than ${this.config.renderTimeoutMs / 1000} s and was stopped.`);
        if (result.exitCode !== 0) {
          const missing = job.logs.some((l) => /No such filter|No option name near/.test(l));
          throw new Error(
            missing
              ? "This FFmpeg was built without a filter that is needed here: libass for captions, or zscale for HDR video. The Docker image has both."
              : `FFmpeg could not process this file. ${job.logs.at(-1) ?? ""}`.trim()
          );
        }
      }
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** Sets the final state once; a cancelled job stays cancelled. */
  private finish(job: RenderJob, status: "completed" | "failed" | "cancelled", error?: string): void {
    if (job.status === "cancelled") return;
    job.status = status;
    job.error = error;
    job.completedAt = new Date().toISOString();
    if (job.startedAt) {
      job.renderSeconds = Math.round((Date.parse(job.completedAt) - Date.parse(job.startedAt)) / 100) / 10;
    }
    this.persistJob(job);
  }

  private appendLog(job: RenderJob, chunk: string): void {
    // Progress bars redraw hundreds of times and would push the useful lines out.
    const lines = chunk
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
      .split(/[\r\n]+/)
      .filter((l) => l.trim() && !/^@hf-|[█░]/.test(l));
    for (const line of lines) {
      job.logs.push(line);
      if (job.logs.length > 200) {
        job.logs.shift();
      }
    }
  }

  private run(job: RenderJob, bin: string, args: string[], cwd: string, signal: AbortSignal, extraEnv = {}): Promise<RunResult> {
    return runProcess(bin, args, {
      cwd,
      env: childEnv(this.config, extraEnv),
      timeoutMs: this.config.renderTimeoutMs,
      signal,
      onOutput: (text) => this.appendLog(job, text),
    });
  }

  private async render(
    job: RenderJob,
    spec: RenderCommandSpec,
    workspaceRoot: string,
    signal: AbortSignal,
    audio?: AudioTrack & { source: Source }
  ): Promise<void> {
    fs.mkdirSync(this.jobDir(job.id), { recursive: true });
    const result = await this.run(job, spec.bin, spec.args, spec.cwd, signal, {
      OUTPUT_VIDEO_PATH: job.outputPath,
      WORKSPACE_ROOT: workspaceRoot,
      VIDEO_JOB_ID: job.id,
    });
    if (signal.aborted) return;
    if (result.timedOut) throw new Error(`Render exceeded ${this.config.renderTimeoutMs / 1000}s and was stopped.`);
    if (result.exitCode !== 0) throw new Error(`Render command exited with status ${result.exitCode ?? "unknown"}.`);

    if (!fs.existsSync(job.outputPath)) {
      const fallback = path.join(spec.cwd, "out.mp4");
      if (!fs.existsSync(fallback)) throw new Error("The render finished but wrote no video file.");
      fs.copyFileSync(fallback, job.outputPath);
    }

    if (audio) {
      const video: Source = { file: job.outputPath, name: "video", info: await probeMedia(this.config, job.outputPath) };
      const mixed = `${job.outputPath}.audio.mp4`;
      await this.runPlan(job, changeAudio(video, audio.source, { ...audio, mode: "replace" }), mixed, signal);
      if (signal.aborted) return;
      fs.renameSync(mixed, job.outputPath);
    }

    job.metadata = await this.probeVideo(job.outputPath);
    if (audio && !job.metadata.hasAudio) throw new Error("The audio track could not be added.");
    job.keyframes = await this.extractDefaultKeyframes(job);
  }

  /** Facts about a result. An unreadable file still has a size. */
  public async probeVideo(filePath: string): Promise<VideoMetadata> {
    const sizeBytes = fs.statSync(filePath).size;
    try {
      const { video, audio, durationSec } = await probeMedia(this.config, filePath);
      return {
        width: video?.width,
        height: video?.height,
        codec: video?.codec,
        audioCodec: audio?.codec,
        fps: video?.fps,
        durationSec: durationSec || undefined,
        hasAudio: Boolean(audio),
        sizeBytes,
      };
    } catch {
      return { sizeBytes };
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
    const httpUrls = this.storage.buildHttpUrls(job.id, job.mediaToken, path.basename(job.outputPath));
    const artifacts: KeyframeArtifact[] = [];

    for (let i = 0; i < timestampsSec.length; i++) {
      const ts = Math.max(0, Number(timestampsSec[i].toFixed(2)));
      const filename = `frame_${i + 1}_${String(ts).replace(".", "_")}s.jpg`;
      const outFile = path.join(framesDir, filename);
      // Small JPEGs: they are for looking at, and the model receives them inside the reply.
      await runProcess(
        this.config.ffmpegBin,
        ["-nostdin", "-y", "-loglevel", "error", ...inputGuard(), "-threads", "1", "-ss", String(ts), "-i", job.outputPath,
          "-frames:v", "1", "-vf", "scale='min(960,iw)':-2", "-q:v", "3", outFile],
        { cwd: framesDir, env: childEnv(this.config), timeoutMs: 20_000 }
      ).catch(() => undefined);
      // A time just past the end gives no file; the other frames are still useful.
      if (fs.existsSync(outFile)) {
        artifacts.push({ timestampSec: ts, filename, localPath: outFile, url: httpUrls?.frameUrl(filename) });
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

    const output = { stdout: "", stderr: "" };
    const result = await runProcess("/bin/sh", ["-c", command], {
      cwd,
      env: childEnv(this.config, { WORKSPACE_ROOT: workspace.rootDir }),
      timeoutMs: Math.min(timeoutMs ?? this.config.commandTimeoutMs, 600_000),
      onOutput: (text, stream) => {
        if (output[stream].length < MAX_COMMAND_OUTPUT) output[stream] += text;
      },
    });
    return { ...result, ...output };
  }

  /** HyperFrames' own gate: lint, runtime errors, layout and contrast. Shares the render slots because it opens a browser. */
  public async checkProject(
    workspaceId: string,
    projectDir?: string
  ): Promise<{ passed: boolean; timedOut: boolean; report: unknown }> {
    const workspace = this.workspaces.getWorkspace(workspaceId);
    const project = resolveProjectDir(workspace, projectDir);
    syncProjectAssets(workspace, project);
    let stdout = "";
    let stderr = "";
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "check-"));
    const result = await this.slots
      .run(async () => {
        copyForOfflineCheck(project, cwd);
        return runProcess(process.execPath, [hyperframesCli(), "check", "--json", "--no-browser-gpu", "--max-issues", "40"], {
          cwd,
          env: childEnv(this.config),
          timeoutMs: this.config.commandTimeoutMs,
          onOutput: (text, stream) => {
            if (stream === "stdout") stdout += text;
            else stderr = (stderr + text).slice(-4000);
          },
        });
      }, needMb("hyperframes", 2e6))
      .finally(() => fs.rmSync(cwd, { recursive: true, force: true }));
    let report: unknown;
    try {
      report = JSON.parse(stdout);
    } catch {
      report = (stdout + stderr).slice(-4000);
    }
    return { passed: result!.exitCode === 0, timedOut: result!.timedOut, report };
  }
}
