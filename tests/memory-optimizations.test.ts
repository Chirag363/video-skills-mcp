import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureDataDirs, loadConfig, ServerConfig } from "../src/config.js";
import { buildRenderCommand } from "../src/render/engines.js";
import { RenderJobManager } from "../src/render/runner.js";
import { MediaStorage } from "../src/render/storage.js";
import { createAppContext } from "../src/server/createMcpServer.js";
import { SkillRegistry } from "../src/skills/registry.js";
import { HttpServerHandle, startHttpServer } from "../src/transports/http.js";
import { WorkspaceManager } from "../src/workspaces/manager.js";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForJobTerminal(
  manager: RenderJobManager,
  jobId: string,
  timeoutMs = 5000
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = manager.getJob(jobId);
    if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
      return job;
    }
    await wait(25);
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

describe("Memory optimizations", () => {
  let tmpDir: string;
  let config: ServerConfig;
  let registry: SkillRegistry;
  let workspaces: WorkspaceManager;
  let storage: MediaStorage;
  let renderJobs: RenderJobManager;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-mem-opt-"));
    config = loadConfig(["--data-dir", tmpDir]);
    config.maxConcurrentRenders = 1;
    config.remotionConcurrency = 1;
    config.ffmpegThreads = 2;
    config.chromiumRendererMaxHeapMb = 512;
    ensureDataDirs(config);

    registry = new SkillRegistry(config);
    workspaces = new WorkspaceManager(config, registry);
    storage = new MediaStorage(config);
    renderJobs = new RenderJobManager(config, workspaces, storage);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serializes render jobs through a FIFO queue when maxConcurrentRenders is 1", async () => {
    const ws = await workspaces.createAssetWorkspace({
      brief: { title: "Queue Test" },
    });

    const writeMp4Stub = (delayMs: number) =>
      `node -e 'const fs=require("fs"); setTimeout(()=>{ fs.writeFileSync(process.env.OUTPUT_VIDEO_PATH, Buffer.from("00000018667479706d703432", "hex")); }, ${delayMs});'`;

    const job1 = await renderJobs.startRender({
      workspaceId: ws.id,
      engine: "custom",
      customCommand: writeMp4Stub(350),
      waitMs: 50,
    });
    const job2 = await renderJobs.startRender({
      workspaceId: ws.id,
      engine: "custom",
      customCommand: writeMp4Stub(10),
      waitMs: 50,
    });

    expect(job1.status).toBe("running");
    expect(job2.status).toBe("queued");
    expect(renderJobs.getQueueStats()).toEqual({
      active: 1,
      queued: 1,
      maxConcurrent: 1,
    });

    const finished1 = await waitForJobTerminal(renderJobs, job1.id);
    const finished2 = await waitForJobTerminal(renderJobs, job2.id);

    expect(finished1.status).toBe("completed");
    expect(finished2.status).toBe("completed");
    expect(finished1.startedAt).toBeTruthy();
    expect(finished2.startedAt).toBeTruthy();
    expect(new Date(finished2.startedAt!).getTime()).toBeGreaterThanOrEqual(
      new Date(finished1.startedAt!).getTime()
    );
    expect(new Date(finished2.startedAt!).getTime()).toBeGreaterThanOrEqual(
      new Date(finished1.completedAt!).getTime() - 20
    );
    expect(renderJobs.getQueueStats()).toEqual({
      active: 0,
      queued: 0,
      maxConcurrent: 1,
    });
  });

  it("cancels a queued render job without disrupting the active render", async () => {
    const ws = await workspaces.createAssetWorkspace({
      brief: { title: "Cancel Queue Test" },
    });

    const job1 = await renderJobs.startRender({
      workspaceId: ws.id,
      engine: "custom",
      customCommand: `node -e 'const fs=require("fs"); setTimeout(()=>{ fs.writeFileSync(process.env.OUTPUT_VIDEO_PATH, Buffer.from("00000018667479706d703432", "hex")); }, 300);'`,
      waitMs: 40,
    });
    const job2 = await renderJobs.startRender({
      workspaceId: ws.id,
      engine: "custom",
      customCommand: `node -e 'process.exit(1);'`,
      waitMs: 0,
    });

    expect(renderJobs.getJob(job2.id).status).toBe("queued");
    const cancelled = renderJobs.cancelJob(job2.id);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.completedAt).toBeTruthy();
    expect(renderJobs.getQueueStats().queued).toBe(0);

    const finished1 = await waitForJobTerminal(renderJobs, job1.id);
    expect(finished1.status).toBe("completed");
    expect(renderJobs.getJob(job2.id).status).toBe("cancelled");
  });

  it("strips inherited NODE_OPTIONS from render subprocesses while preserving CHILD_NODE_OPTIONS", async () => {
    const ws = await workspaces.createAssetWorkspace({
      brief: { title: "Env Isolation Test" },
    });

    const prevNodeOpts = process.env.NODE_OPTIONS;
    const prevChildOpts = process.env.CHILD_NODE_OPTIONS;
    process.env.NODE_OPTIONS = "--max-old-space-size=256";
    delete process.env.CHILD_NODE_OPTIONS;

    try {
      const res = await renderJobs.runWorkspaceCommand(
        ws.id,
        `node -e 'console.log(JSON.stringify({ nodeOptions: process.env.NODE_OPTIONS ?? null, ffmpegThreads: process.env.FFMPEG_THREADS, maxHeap: process.env.CHROMIUM_RENDERER_MAX_HEAP_MB }))'`
      );
      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout.trim()) as {
        nodeOptions: string | null;
        ffmpegThreads: string;
        maxHeap: string;
      };
      expect(parsed.nodeOptions).toBeNull();
      expect(parsed.ffmpegThreads).toBe("2");
      expect(parsed.maxHeap).toBe("512");

      process.env.CHILD_NODE_OPTIONS = "--max-old-space-size=1024";
      const res2 = await renderJobs.runWorkspaceCommand(
        ws.id,
        `node -e 'console.log(process.env.NODE_OPTIONS || "")'`
      );
      expect(res2.stdout.trim()).toBe("--max-old-space-size=1024");
    } finally {
      if (prevNodeOpts === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = prevNodeOpts;
      if (prevChildOpts === undefined) delete process.env.CHILD_NODE_OPTIONS;
      else process.env.CHILD_NODE_OPTIONS = prevChildOpts;
    }
  });

  it("applies memory-saving flags to remotion, html-playwright, and ffmpeg commands without duplicating overrides", async () => {
    const ws = await workspaces.createAssetWorkspace({
      brief: { title: "Flags Test" },
    });
    config.chromiumBin = "/usr/bin/chromium";
    const outFile = path.join(tmpDir, "out.mp4");

    const remotionSpec = buildRenderCommand(config, ws, { engine: "remotion" }, outFile);
    expect(remotionSpec.args).toContain("--concurrency=1");
    expect(remotionSpec.args).toContain("--browser-executable=/usr/bin/chromium");

    const remotionCustom = buildRenderCommand(
      config,
      ws,
      {
        engine: "remotion",
        extraArgs: ["--concurrency=4", "--browser-executable=/custom/chrome"],
      },
      outFile
    );
    expect(
      remotionCustom.args.filter((a) => a.startsWith("--concurrency")).length
    ).toBe(1);
    expect(remotionCustom.args).toContain("--concurrency=4");
    expect(
      remotionCustom.args.filter((a) => a.startsWith("--browser-executable")).length
    ).toBe(1);
    expect(remotionCustom.args).toContain("--browser-executable=/custom/chrome");

    const htmlSpec = buildRenderCommand(config, ws, { engine: "html-playwright" }, outFile);
    const scriptContent = fs.readFileSync(htmlSpec.args[0], "utf8");
    expect(scriptContent).toContain("--renderer-process-limit=1");
    expect(scriptContent).toContain("--disable-extensions");
    expect(scriptContent).toContain("--mute-audio");
    expect(scriptContent).toContain("--js-flags=--max-old-space-size=");
    expect(scriptContent).toContain('"-threads"');
    expect(scriptContent).toContain('"-crf"');

    const ffmpegSpec = buildRenderCommand(config, ws, { engine: "ffmpeg" }, outFile);
    expect(ffmpegSpec.args).toContain("-threads");
    expect(ffmpegSpec.args).toContain("2");
  });

  it("streams URL asset downloads directly to disk and cleans up .part files on size overflow", async () => {
    config.maxAssetDownloadBytes = 64 * 1024;
    const validManager = new WorkspaceManager(config, registry);
    const ws = await validManager.createAssetWorkspace({
      brief: { title: "Stream Asset Test" },
    });

    const validPayload = Buffer.alloc(32 * 1024, 0x41);
    const oversizedPayload = Buffer.alloc(128 * 1024, 0x42);

    const server = http.createServer((req, res) => {
      if (req.url === "/valid.bin") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(validPayload);
      } else if (req.url === "/oversized-chunked.bin") {
        // Omit Content-Length to exercise streaming byte limiter
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        const chunk = oversizedPayload.subarray(0, 16 * 1024);
        for (let i = 0; i < 8; i++) {
          res.write(chunk);
        }
        res.end();
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const staged = await validManager.stageAsset(ws.id, {
        name: "valid.bin",
        url: `http://127.0.0.1:${port}/valid.bin`,
      });
      expect(staged.sizeBytes).toBe(validPayload.byteLength);
      const written = fs.readFileSync(path.join(ws.assetsDir, "valid.bin"));
      expect(written.equals(validPayload)).toBe(true);

      await expect(
        validManager.stageAsset(ws.id, {
          name: "too-big.bin",
          url: `http://127.0.0.1:${port}/oversized-chunked.bin`,
        })
      ).rejects.toThrow(/exceeds size limit/i);

      const assetFiles = fs.readdirSync(ws.assetsDir);
      expect(assetFiles).toEqual(["valid.bin"]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

describe("HTTP idle session eviction & /health telemetry", () => {
  let tmpDir: string;
  let httpHandle: HttpServerHandle;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-http-evict-"));
    const config = loadConfig(["--transport", "http", "--port", "0", "--data-dir", tmpDir]);
    config.port = 0;
    config.host = "127.0.0.1";
    config.sessionIdleTtlMs = 150;
    ensureDataDirs(config);

    const ctx = createAppContext(config);
    httpHandle = await startHttpServer(ctx);
  });

  afterEach(async () => {
    await httpHandle.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("evicts idle MCP sessions and exposes activeSessions, renderQueue, and memoryMb on /health", async () => {
    const baseUrl = `http://127.0.0.1:${httpHandle.port}`;

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "evict-test", version: "1.0.0" },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    await initRes.text();

    const health1 = (await (await fetch(`${baseUrl}/health`)).json()) as {
      counts: { activeSessions: number };
      renderQueue: { active: number; queued: number; maxConcurrent: number };
      memoryMb: { rss: number; heapUsed: number; heapTotal: number };
    };
    expect(health1.counts.activeSessions).toBe(1);
    expect(health1.renderQueue).toEqual({ active: 0, queued: 0, maxConcurrent: 1 });
    expect(health1.memoryMb.rss).toBeGreaterThan(0);

    await wait(350);

    const health2 = (await (await fetch(`${baseUrl}/health`)).json()) as {
      counts: { activeSessions: number };
    };
    expect(health2.counts.activeSessions).toBe(0);

    const staleRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": sessionId!,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      }),
    });
    expect(staleRes.status).toBe(400);
  });
});
