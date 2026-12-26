import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { scaffoldVideoProject } from "../../render/engines.js";
import { RenderJobManager } from "../../render/runner.js";
import { WorkspaceManager } from "../../workspaces/manager.js";

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `Error: ${message}` }],
  };
}

const engineEnum = z.enum([
  "hyperframes",
  "remotion",
  "html-playwright",
  "openmontage",
  "ffmpeg",
  "custom",
]);

export function registerRenderTools(
  server: McpServer,
  workspaces: WorkspaceManager,
  renderJobs: RenderJobManager
): void {
  server.registerTool(
    "scaffold_video_project",
    {
      title: "Scaffold Video Project",
      description:
        "Initialize starter files inside a workspace's `video/` folder for the chosen rendering engine (`hyperframes`, `remotion`, `html-playwright`, `openmontage`, `ffmpeg`).",
      inputSchema: {
        workspaceId: z.string().min(1),
        engine: engineEnum.describe("Target video rendering engine."),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        fps: z.number().int().min(1).max(120).optional(),
        durationSec: z.number().positive().max(600).optional(),
        overwrite: z.boolean().optional().describe("Overwrite existing starter files if present (default false)."),
      },
    },
    async (params) => {
      try {
        const ws = workspaces.getWorkspace(params.workspaceId);
        const result = scaffoldVideoProject(ws, {
          engine: params.engine,
          width: params.width,
          height: params.height,
          fps: params.fps,
          durationSec: params.durationSec,
          overwrite: params.overwrite,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "start_render_job",
    {
      title: "Start Video Render Job",
      description:
        "Render the workspace's video composition to MP4 asynchronously. Returns job status, local file path, HTTP download/preview URLs, optional cloud URL (if S3/R2 configured), and auto-extracted QA keyframes upon completion.",
      inputSchema: {
        workspaceId: z.string().min(1),
        engine: engineEnum,
        entryFile: z
          .string()
          .optional()
          .describe("Entry file inside video/ (e.g. 'index.html' for hyperframes/html-playwright, 'src/index.ts' for remotion)."),
        compositionId: z
          .string()
          .optional()
          .describe("Remotion composition ID (default 'MainVideo')."),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        fps: z.number().int().min(1).max(120).optional(),
        durationSec: z.number().positive().max(600).optional(),
        customCommand: z
          .string()
          .optional()
          .describe("Required when engine is 'openmontage' or 'custom'. Write output to $OUTPUT_VIDEO_PATH."),
        extraArgs: z.array(z.string()).optional().describe("Additional CLI flags passed to the underlying engine."),
        waitMs: z
          .number()
          .int()
          .min(0)
          .max(60000)
          .optional()
          .describe("Milliseconds to wait synchronously before returning (default 2000). Poll with get_render_job if still running."),
      },
    },
    async (params) => {
      try {
        const job = await renderJobs.startRender(params);
        return jsonResult({
          ...job,
          mediaToken: undefined,
          logs: job.logs.slice(-30),
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "get_render_job",
    {
      title: "Get Render Job Status & Output URLs",
      description:
        "Poll status, logs, metadata, download/preview URLs, cloud URL, and keyframe list for a render job.",
      inputSchema: {
        jobId: z.string().min(1),
        logLines: z.number().int().min(1).max(200).optional().describe("Number of trailing log lines to return (default 40)."),
      },
    },
    async ({ jobId, logLines }) => {
      try {
        const job = renderJobs.getJob(jobId);
        return jsonResult({
          ...job,
          mediaToken: undefined,
          logs: job.logs.slice(-(logLines ?? 40)),
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "list_render_jobs",
    {
      title: "List Render Jobs",
      description: "List recent render jobs, optionally filtered by workspaceId.",
      inputSchema: {
        workspaceId: z.string().optional(),
      },
    },
    async ({ workspaceId }) => {
      try {
        const jobs = renderJobs.listJobs(workspaceId).map((j) => ({
          id: j.id,
          workspaceId: j.workspaceId,
          engine: j.engine,
          status: j.status,
          createdAt: j.createdAt,
          completedAt: j.completedAt,
          outputPath: j.outputPath,
          downloadUrl: j.downloadUrl,
          previewUrl: j.previewUrl,
          cloudUrl: j.cloudUrl,
          error: j.error,
        }));
        return jsonResult({ count: jobs.length, jobs });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "cancel_render_job",
    {
      title: "Cancel Render Job",
      description: "Cancel a currently running render job.",
      inputSchema: {
        jobId: z.string().min(1),
      },
    },
    async ({ jobId }) => {
      try {
        const job = renderJobs.cancelJob(jobId);
        return jsonResult({ id: job.id, status: job.status });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "inspect_video_frames",
    {
      title: "Inspect Rendered Video Keyframes (Visual QA)",
      description:
        "Return PNG keyframe images from a completed render job directly as MCP image content blocks so a vision-capable model can visually verify layout, typography, animations, and timing.",
      inputSchema: {
        jobId: z.string().min(1),
        timestampsSec: z
          .array(z.number().min(0))
          .max(8)
          .optional()
          .describe("Optional specific timestamps in seconds to sample. If omitted, returns the job's auto-extracted keyframes."),
      },
    },
    async ({ jobId, timestampsSec }) => {
      try {
        const job = renderJobs.getJob(jobId);
        const frames =
          timestampsSec && timestampsSec.length > 0
            ? await renderJobs.extractKeyframes(jobId, timestampsSec)
            : job.keyframes;

        if (!frames.length) {
          return errorResult(
            `No keyframes available for job "${jobId}" (status: ${job.status}). Ensure ffmpeg is installed and the video rendered successfully.`
          );
        }

        const content: Array<
          | { type: "text"; text: string }
          | { type: "image"; data: string; mimeType: string }
        > = [
          {
            type: "text",
            text: JSON.stringify(
              {
                jobId: job.id,
                metadata: job.metadata,
                downloadUrl: job.downloadUrl,
                previewUrl: job.previewUrl,
                cloudUrl: job.cloudUrl,
                frames: frames.map((f) => ({
                  timestampSec: f.timestampSec,
                  filename: f.filename,
                  url: f.url,
                })),
              },
              null,
              2
            ),
          },
        ];

        for (const frame of frames) {
          if (fs.existsSync(frame.localPath)) {
            const b64 = fs.readFileSync(frame.localPath).toString("base64");
            content.push({
              type: "image",
              data: b64,
              mimeType: "image/png",
            });
          }
        }

        return { content };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "run_workspace_command",
    {
      title: "Run Command Inside Workspace",
      description:
        "Run a build, lint, package install, or skill helper command inside a workspace (e.g. `npm install`, `npx hyperframes lint`, `npx tsc --noEmit`). Server secrets are stripped from the environment.",
      inputSchema: {
        workspaceId: z.string().min(1),
        command: z.string().min(1).describe("Shell command to execute inside the workspace subdirectory."),
        cwdSubdir: z
          .string()
          .optional()
          .describe("Working directory relative to workspace root (default 'video')."),
        timeoutMs: z.number().int().min(1000).max(600000).optional(),
      },
    },
    async ({ workspaceId, command, cwdSubdir, timeoutMs }) => {
      try {
        const result = await renderJobs.runWorkspaceCommand(
          workspaceId,
          command,
          cwdSubdir ?? "video",
          timeoutMs
        );
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
}
