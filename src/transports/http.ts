import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import cors from "cors";
import express, { Request, Response, NextFunction } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { AppContext, createMcpServer } from "../server/createMcpServer.js";

interface HttpSession {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastActivityAt: number;
}

function roundMb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

function checkBinaryAvailable(bin: string, args: string[] = ["-version"]): boolean {
  try {
    execFileSync(bin, args, { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface HttpServerHandle {
  app: express.Express;
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}

function createHttpAppWithCleanup(ctx: AppContext): {
  app: express.Express;
  cleanup: () => Promise<void>;
} {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "32mb" }));

  const sessions = new Map<string, HttpSession>();

  const closeSession = (id: string, session: HttpSession): void => {
    sessions.delete(id);
    void session.transport.close().catch(() => {});
    void session.server.close().catch(() => {});
  };

  const evictExpiredSessions = (): void => {
    const now = Date.now();
    for (const [id, session] of sessions.entries()) {
      if (now - session.lastActivityAt > ctx.config.sessionIdleTtlMs) {
        closeSession(id, session);
      }
    }
  };

  const evictOldestSessionIfFull = (): void => {
    while (sessions.size >= ctx.config.maxHttpSessions) {
      let oldestId: string | undefined;
      let oldestActivity = Infinity;
      for (const [id, session] of sessions.entries()) {
        if (session.lastActivityAt < oldestActivity) {
          oldestActivity = session.lastActivityAt;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      const oldest = sessions.get(oldestId);
      if (oldest) closeSession(oldestId, oldest);
    }
  };

  const sweepIntervalMs = Math.min(
    60_000,
    Math.max(50, Math.floor(ctx.config.sessionIdleTtlMs / 2))
  );
  const sweepTimer = setInterval(evictExpiredSessions, sweepIntervalMs);
  sweepTimer.unref();

  const cleanup = async (): Promise<void> => {
    clearInterval(sweepTimer);
    const active = Array.from(sessions.entries());
    sessions.clear();
    await Promise.allSettled(
      active.flatMap(([, session]) => [
        session.transport.close().catch(() => {}),
        session.server.close().catch(() => {}),
      ])
    );
  };

  const requireMcpAuth = (req: Request, res: Response, next: NextFunction): void => {
    const configuredToken = ctx.config.authToken;
    if (!configuredToken) {
      next();
      return;
    }
    const authHeader = req.headers.authorization || "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match || !timingSafeEqualStr(match[1], configuredToken)) {
      res.status(401).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Unauthorized: valid Bearer token required." },
        id: null,
      });
      return;
    }
    next();
  };

  const verifyMediaToken = (req: Request, jobToken: string): boolean => {
    const queryToken = typeof req.query.token === "string" ? req.query.token : "";
    if (queryToken && timingSafeEqualStr(queryToken, jobToken)) return true;

    // Also accept server auth token if configured
    if (ctx.config.authToken) {
      const authHeader = req.headers.authorization || "";
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      if (match && timingSafeEqualStr(match[1], ctx.config.authToken)) return true;
    }
    return false;
  };

  // Health & runtime capabilities endpoint
  app.get("/health", (_req, res) => {
    evictExpiredSessions();
    const mem = process.memoryUsage();
    res.json({
      status: "ok",
      name: "video-skills-mcp",
      version: "1.0.0",
      transport: ctx.config.statelessHttp ? "streamable-http-stateless" : "streamable-http",
      nodeVersion: process.version,
      runtimes: {
        ffmpeg: checkBinaryAvailable(ctx.config.ffmpegBin, ["-version"]),
        ffprobe: checkBinaryAvailable(ctx.config.ffprobeBin, ["-version"]),
        chromium: Boolean(ctx.config.chromiumBin && fs.existsSync(ctx.config.chromiumBin)),
        chromiumPath: ctx.config.chromiumBin || null,
        cloudStorage: ctx.storage.isCloudUploadEnabled(),
      },
      counts: {
        installedSkills: ctx.registry.listInstalled().length,
        workspaces: ctx.workspaces.listWorkspaces().length,
        renderJobs: ctx.renderJobs.listJobs().length,
        activeSessions: sessions.size,
      },
      renderQueue: ctx.renderJobs.getQueueStats(),
      memoryMb: {
        rss: roundMb(mem.rss),
        heapUsed: roundMb(mem.heapUsed),
        heapTotal: roundMb(mem.heapTotal),
      },
    });
  });

  // Streamable HTTP MCP endpoints: POST /mcp, GET /mcp, DELETE /mcp
  app.post("/mcp", requireMcpAuth, async (req: Request, res: Response) => {
    try {
      if (ctx.config.statelessHttp) {
        const server = createMcpServer(ctx);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      evictExpiredSessions();
      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      if (sessionId && sessions.has(sessionId)) {
        const existing = sessions.get(sessionId)!;
        existing.lastActivityAt = Date.now();
        await existing.transport.handleRequest(req, res, req.body);
        return;
      }

      if (!sessionId && isInitializeRequest(req.body)) {
        evictOldestSessionIfFull();
        const server = createMcpServer(ctx);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
          onsessioninitialized: (id) => {
            sessions.set(id, { server, transport, lastActivityAt: Date.now() });
          },
        });

        transport.onclose = () => {
          const id = transport.sessionId;
          if (id) {
            sessions.delete(id);
          }
          void server.close().catch(() => {});
        };

        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
        return;
      }

      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: missing or invalid MCP session ID." },
        id: null,
      });
    } catch (err) {
      console.error("[video-skills-mcp] Error handling POST /mcp:", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal MCP server error" },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", requireMcpAuth, async (req: Request, res: Response) => {
    evictExpiredSessions();
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !sessions.has(sessionId)) {
      res.status(400).send("Invalid or missing mcp-session-id header.");
      return;
    }
    const existing = sessions.get(sessionId)!;
    existing.lastActivityAt = Date.now();
    await existing.transport.handleRequest(req, res);
  });

  app.delete("/mcp", requireMcpAuth, async (req: Request, res: Response) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !sessions.has(sessionId)) {
      res.status(400).send("Invalid or missing mcp-session-id header.");
      return;
    }
    const session = sessions.get(sessionId)!;
    await session.transport.handleRequest(req, res);
    sessions.delete(sessionId);
    await session.server.close().catch(() => {});
  });

  // Stream rendered MP4 with HTTP Range support
  app.get("/media/:jobId/video.mp4", (req: Request, res: Response) => {
    try {
      const job = ctx.renderJobs.getJob(String(req.params.jobId));
      if (!verifyMediaToken(req, job.mediaToken)) {
        res.status(403).send("Forbidden: invalid media token.");
        return;
      }
      if (!fs.existsSync(job.outputPath)) {
        res.status(404).send("Rendered video not available yet.");
        return;
      }
      const stat = fs.statSync(job.outputPath);
      const range = req.headers.range;
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Accept-Ranges", "bytes");

      if (range) {
        const match = range.match(/bytes=(\d*)-(\d*)/);
        if (match) {
          const start = match[1] ? parseInt(match[1], 10) : 0;
          const end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
          if (start <= end && start < stat.size) {
            res.status(206);
            res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
            res.setHeader("Content-Length", String(end - start + 1));
            fs.createReadStream(job.outputPath, { start, end }).pipe(res);
            return;
          }
        }
      }

      res.setHeader("Content-Length", String(stat.size));
      fs.createReadStream(job.outputPath).pipe(res);
    } catch {
      res.status(404).send("Render job not found.");
    }
  });

  // Serve extracted keyframe PNGs
  app.get("/media/:jobId/frames/:filename", (req: Request, res: Response) => {
    try {
      const job = ctx.renderJobs.getJob(String(req.params.jobId));
      if (!verifyMediaToken(req, job.mediaToken)) {
        res.status(403).send("Forbidden: invalid media token.");
        return;
      }
      const safeName = path.basename(String(req.params.filename));
      const framePath = path.join(path.dirname(job.outputPath), "frames", safeName);
      if (!fs.existsSync(framePath)) {
        res.status(404).send("Keyframe not found.");
        return;
      }
      res.setHeader("Content-Type", "image/png");
      fs.createReadStream(framePath).pipe(res);
    } catch {
      res.status(404).send("Render job not found.");
    }
  });

  // Lightweight HTML5 video preview page
  app.get("/preview/:jobId", (req: Request, res: Response) => {
    try {
      const job = ctx.renderJobs.getJob(String(req.params.jobId));
      if (!verifyMediaToken(req, job.mediaToken)) {
        res.status(403).send("Forbidden: invalid media token.");
        return;
      }
      const tokenQs = `?token=${encodeURIComponent(job.mediaToken)}`;
      const videoSrc = `/media/${encodeURIComponent(job.id)}/video.mp4${tokenQs}`;
      const framesHtml = job.keyframes
        .map(
          (f) => `
          <figure>
            <img src="/media/${encodeURIComponent(job.id)}/frames/${encodeURIComponent(f.filename)}${tokenQs}" alt="Frame at ${f.timestampSec}s" />
            <figcaption>${f.timestampSec}s</figcaption>
          </figure>`
        )
        .join("\n");

      const meta = job.metadata
        ? `${job.metadata.width ?? "?"}x${job.metadata.height ?? "?"} · ${job.metadata.fps ?? "?"}fps · ${job.metadata.durationSec?.toFixed(2) ?? "?"}s · ${(job.metadata.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
        : job.status;

      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Preview — ${job.id}</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #09090b; color: #f4f4f5; max-width: 1080px; margin: 0 auto; padding: 32px 20px; }
    h1 { font-size: 20px; margin-bottom: 6px; }
    .meta { color: #a1a1aa; font-size: 14px; margin-bottom: 20px; }
    video { width: 100%; border-radius: 12px; background: #000; border: 1px solid #27272a; }
    .actions { margin: 16px 0 28px; display: flex; gap: 12px; }
    a.btn { background: #6366f1; color: #fff; text-decoration: none; padding: 10px 16px; border-radius: 8px; font-size: 14px; font-weight: 600; }
    .frames { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
    figure { margin: 0; background: #18181b; border: 1px solid #27272a; border-radius: 10px; overflow: hidden; }
    figure img { width: 100%; display: block; }
    figcaption { padding: 8px 10px; font-size: 12px; color: #a1a1aa; }
  </style>
</head>
<body>
  <h1>Render Preview: ${job.id}</h1>
  <div class="meta">Engine: ${job.engine} · Workspace: ${job.workspaceId} · ${meta}</div>
  <video controls autoplay loop playsinline src="${videoSrc}"></video>
  <div class="actions">
    <a class="btn" href="${videoSrc}" download="${job.id}.mp4">Download MP4</a>
    ${job.cloudUrl ? `<a class="btn" href="${job.cloudUrl}" target="_blank" rel="noreferrer">Open Cloud URL</a>` : ""}
  </div>
  ${framesHtml ? `<h2>QA Keyframes</h2><div class="frames">${framesHtml}</div>` : ""}
</body>
</html>`);
    } catch {
      res.status(404).send("Render job not found.");
    }
  });

  return { app, cleanup };
}

export function buildHttpApp(ctx: AppContext): express.Express {
  return createHttpAppWithCleanup(ctx).app;
}

export async function startHttpServer(ctx: AppContext): Promise<HttpServerHandle> {
  const { app, cleanup } = createHttpAppWithCleanup(ctx);
  return new Promise((resolve) => {
    const server = app.listen(ctx.config.port, ctx.config.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : ctx.config.port;
      console.error(
        `[video-skills-mcp] Streamable HTTP listening on http://${ctx.config.host}:${boundPort}/mcp (health: /health)`
      );
      resolve({
        app,
        server,
        port: boundPort,
        close: async () => {
          await cleanup();
          await new Promise<void>((res, rej) => {
            server.close((err) => (err ? rej(err) : res()));
          });
        },
      });
    });
  });
}
