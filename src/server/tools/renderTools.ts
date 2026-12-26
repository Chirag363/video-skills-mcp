import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ServerConfig } from "../../config.js";
import { scaffoldVideoProject } from "../../render/engines.js";
import { RenderJobManager } from "../../render/runner.js";
import { mediaType } from "../../render/storage.js";
import { WorkspaceManager } from "../../workspaces/manager.js";
import { errorResult, jobView, jsonResult } from "./results.js";

const MAX_INLINE_BYTES = 1_500_000;
const SAFE_ENGINES = ["hyperframes", "html-playwright"] as const;
const ALL_ENGINES = [...SAFE_ENGINES, "remotion", "openmontage", "ffmpeg", "custom"] as const;

export function registerRenderTools(
  server: McpServer,
  workspaces: WorkspaceManager,
  renderJobs: RenderJobManager,
  config: ServerConfig
): void {
  const engineEnum = z.enum(config.allowUnsafeTools ? ALL_ENGINES : SAFE_ENGINES);

  server.registerTool(
    "scaffold_video_project",
    {
      title: "Scaffold Video Project",
      description:
        "Initialize starter files inside a workspace's `video/` folder for the chosen rendering engine.",
      inputSchema: {
        workspaceId: z.string().min(1),
        engine: engineEnum.describe("Target video rendering engine."),
        width: z.number().int().min(16).max(3840).optional(),
        height: z.number().int().min(16).max(3840).optional(),
        fps: z.number().int().min(1).max(120).optional(),
        durationSec: z.number().positive().max(600).optional(),
        overwrite: z.boolean().optional().describe("Overwrite existing starter files if present (default false)."),
      },
    },
    async (params) => {
      try {
        const ws = workspaces.getWorkspace(params.workspaceId);
        const result = scaffoldVideoProject(config, ws, {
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
    "check_video_project",
    {
      title: "Check HyperFrames Project",
      description:
        "Run HyperFrames' checks on a project: lint, runtime errors, layout and text contrast. Fix every error before rendering.",
      inputSchema: {
        workspaceId: z.string().min(1),
        projectDir: z.string().optional().describe("Project folder inside video/ (default: video/ itself)."),
      },
    },
    async ({ workspaceId, projectDir }) => {
      try {
        return jsonResult(await renderJobs.checkProject(workspaceId, projectDir));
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
        "Render the workspace's video to MP4 in the background. Get the person's approval of the storyboard first. Poll get_render_job for the result.",
      inputSchema: {
        workspaceId: z.string().min(1),
        engine: engineEnum,
        projectDir: z.string().optional().describe("hyperframes only: project folder inside video/ (default: video/ itself)."),
        quality: z.enum(["draft", "delivery"]).optional().describe("'draft' is for checking and is drawn at half size or lower quality (default 'delivery')."),
        audio: z
          .object({
            path: z.string().min(1).describe("Audio file in the workspace, e.g. 'assets/music.mp3', or a job id."),
            startSec: z.number().min(0).optional().describe("Where in the track to start (default 0)."),
            volume: z.number().min(0).max(2).optional().describe("1 keeps the original level (default)."),
            loop: z.boolean().optional().describe("Repeat a track that is shorter than the video."),
          })
          .optional()
          .describe("One track laid under the whole video, with a fade-out. Replaces sound already in the composition."),
        entryFile: z
          .string()
          .optional()
          .describe("Entry file inside video/ (default 'index.html')."),
        width: z.number().int().min(16).max(3840).optional(),
        height: z.number().int().min(16).max(3840).optional(),
        fps: z.number().int().min(1).max(120).optional(),
        durationSec: z.number().positive().max(600).optional(),
        ...(config.allowUnsafeTools
          ? {
              compositionId: z
                .string()
                .optional()
                .describe("Remotion composition ID (default 'MainVideo')."),
              customCommand: z
                .string()
                .optional()
                .describe("Required when engine is 'openmontage' or 'custom'. Write output to $OUTPUT_VIDEO_PATH."),
              extraArgs: z.array(z.string()).optional().describe("Additional CLI flags passed to the underlying engine."),
            }
          : {}),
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
        return jsonResult(jobView(job, 30));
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
        return jsonResult(jobView(renderJobs.getJob(jobId), logLines ?? 40));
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
          operation: j.operation,
          status: j.status,
          createdAt: j.createdAt,
          completedAt: j.completedAt,
          outputPath: j.outputPath,
          downloadPath: j.downloadPath,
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
        "Return small keyframe images from a completed job directly as MCP image content blocks so a vision-capable model can visually verify layout, typography, animations, and timing.",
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

        for (const frame of frames.slice(0, 8)) {
          // The whole reply is held in memory, so large stills are left to their download path.
          if ((fs.statSync(frame.localPath, { throwIfNoEntry: false })?.size ?? Infinity) <= MAX_INLINE_BYTES) {
            const b64 = fs.readFileSync(frame.localPath).toString("base64");
            content.push({
              type: "image",
              data: b64,
              mimeType: mediaType(frame.filename),
            });
          }
        }

        return { content };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  if (!config.allowUnsafeTools) return;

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
