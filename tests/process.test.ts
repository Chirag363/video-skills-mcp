import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runProcess } from "../src/process.js";
import { createAppContext } from "../src/server/createMcpServer.js";
import { httpConfig, isAlive, tempDir, wait } from "./helpers.js";

let tmp: string;
beforeEach(() => {
  tmp = tempDir("video-process");
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Ignores SIGTERM and starts a grandchild in its own process group, as browsers do.
const STUBBORN = `
const { spawn } = require("node:child_process");
process.on("SIGTERM", () => {});
const child = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
require("node:fs").writeFileSync(process.argv[2], JSON.stringify([process.pid, child.pid]));
setInterval(() => {}, 1000);
`;

async function pids(file: string): Promise<number[]> {
  for (let i = 0; i < 100 && !(fs.existsSync(file) && fs.statSync(file).size); i++) await wait(50);
  return JSON.parse(fs.readFileSync(file, "utf8")) as number[];
}

describe("stopping processes", () => {
  it("gives a command its own temp folder and deletes it afterwards", async () => {
    let dir = "";
    const script = "require('node:fs').writeFileSync(process.env.TMPDIR + '/x', ''); process.stdout.write(process.env.TMPDIR)";
    const result = await runProcess(process.execPath, ["-e", script], {
      cwd: tmp, env: process.env, timeoutMs: 5000, onOutput: (text) => (dir += text),
    });
    expect(result.exitCode).toBe(0);
    expect(path.basename(dir)).toMatch(/^run-/);
    for (let i = 0; i < 40 && fs.existsSync(dir); i++) await wait(25);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("kills everything a command started when it times out", async () => {
    const script = path.join(tmp, "s.cjs");
    const file = path.join(tmp, "pids");
    fs.writeFileSync(script, STUBBORN);
    const result = await runProcess(process.execPath, [script, file], { cwd: tmp, env: process.env, timeoutMs: 1500 });
    expect(result.timedOut).toBe(true);
    await wait(100);
    expect((await pids(file)).map(isAlive)).toEqual([false, false]);
  }, 15_000);

  it("kills everything when a render is cancelled, and frees its slot", async () => {
    const ctx = createAppContext(httpConfig(path.join(tmp, "data"), { allowUnsafeTools: true }));
    const ws = await ctx.workspaces.createAssetWorkspace({ brief: { title: "x" } });
    const file = path.join(tmp, "pids");
    ctx.workspaces.writeFile(ws.id, "video/s.cjs", STUBBORN);
    const job = await ctx.renderJobs.startRender({
      workspaceId: ws.id,
      engine: "custom",
      customCommand: `node s.cjs "${file}"`,
      waitMs: 0,
    });
    const started = await pids(file);
    expect(started.map(isAlive)).toEqual([true, true]);
    expect(ctx.renderJobs.cancelJob(job.id).status).toBe("cancelled");
    expect(ctx.renderJobs.isWorkspaceBusy(ws.id)).toBe(true);
    for (let i = 0; i < 100 && ctx.renderJobs.isWorkspaceBusy(ws.id); i++) await wait(50);
    await wait(100); // killed processes stay in the table until init has collected them
    expect(started.map(isAlive)).toEqual([false, false]);
    expect(ctx.renderJobs.getJob(job.id).status).toBe("cancelled");
    expect(ctx.renderJobs.getQueueStats().active).toBe(0);
  }, 15_000);
});
