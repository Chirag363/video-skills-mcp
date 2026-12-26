import { ChildProcess, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const GRACE_MS = 3000;
const running = new Set<ChildProcess>();

/** Child pids of every process, read once. Browsers start their own process group, so a group kill alone misses them. */
function descendants(rootPids: Iterable<number>): Set<number> {
  const children = new Map<number, number[]>();
  try {
    const table = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 5000 });
    for (const line of table.split("\n")) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);
      if (pid && ppid) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
    }
  } catch {
    // Without ps the process group is still killed below.
  }
  const found = new Set<number>(rootPids);
  for (const pid of found) for (const child of children.get(pid) ?? []) found.add(child);
  return found;
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // Already gone.
  }
}

function killTree(pid: number, seen: Set<number>): void {
  for (const p of descendants([pid, ...seen])) signal(p, "SIGKILL");
  signal(-pid, "SIGKILL");
}

export interface RunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  onOutput?: (text: string, stream: "stdout" | "stderr") => void;
  signal?: AbortSignal;
}

export interface RunResult {
  exitCode: number | null;
  timedOut: boolean;
}

/**
 * Runs a command and, on timeout or abort, stops it together with everything it started.
 * Each run gets its own TMPDIR, so a killed render cannot leave large files behind.
 */
export function runProcess(bin: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      resolve({ exitCode: null, timedOut: false });
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-"));
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: { ...options.env, TMPDIR: tmp },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    running.add(child);
    let timedOut = false;
    let hardKill: NodeJS.Timeout | undefined;
    let killed: Promise<void> | undefined;

    const stop = (): void => {
      if (killed || !child.pid) return;
      const pid = child.pid;
      const seen = descendants([pid]);
      signal(-pid, "SIGTERM");
      // The full grace period always runs: grandchildren can outlive the command that started them.
      killed = new Promise((done) => {
        hardKill = setTimeout(() => {
          killTree(pid, seen);
          done();
        }, GRACE_MS);
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", stop, { once: true });

    const finish = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      running.delete(child);
      fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 }, () => {});
    };

    child.stdout.on("data", (buf: Buffer) => options.onOutput?.(buf.toString("utf8"), "stdout"));
    child.stderr.on("data", (buf: Buffer) => options.onOutput?.(buf.toString("utf8"), "stderr"));
    child.on("error", (err) => {
      if (hardKill) clearTimeout(hardKill);
      finish();
      reject(err);
    });
    const closed = new Promise<void>((done) => child.on("close", () => done()));
    child.on("exit", async (code) => {
      if (killed) await killed;
      // Read the remaining output, but do not wait for a grandchild that keeps the pipes open.
      else await Promise.race([closed, new Promise((r) => setTimeout(r, 1000))]);
      finish();
      resolve({ exitCode: code, timedOut });
    });
  });
}

/** Commands run in their own process groups, so they must be stopped explicitly when the server exits. */
export function killAllOnExit(): void {
  process.once("exit", () => {
    for (const child of running) if (child.pid) killTree(child.pid, new Set());
  });
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(name, () => process.exit(0));
  }
}
