import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ServerConfig } from "../config.js";
import { createSlots, RenderJobManager } from "../render/runner.js";
import { MediaStorage } from "../render/storage.js";
import { SkillRegistry } from "../skills/registry.js";
import { WorkspaceManager } from "../workspaces/manager.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { registerBriefTool } from "./tools/briefTool.js";
import { registerMediaTools } from "./tools/mediaTools.js";
import { registerRenderTools } from "./tools/renderTools.js";
import { registerSkillTools } from "./tools/skillTools.js";
import { registerWorkspaceTools } from "./tools/workspaceTools.js";

export interface AppContext {
  config: ServerConfig;
  registry: SkillRegistry;
  workspaces: WorkspaceManager;
  storage: MediaStorage;
  renderJobs: RenderJobManager;
}

export function createAppContext(
  config: ServerConfig,
  registry = new SkillRegistry(config),
  slots = createSlots(config)
): AppContext {
  const workspaces = new WorkspaceManager(config, registry);
  const storage = new MediaStorage(config);
  const renderJobs = new RenderJobManager(config, workspaces, storage, slots);
  return { config, registry, workspaces, storage, renderJobs };
}

const INSTRUCTIONS = `Edits existing videos and makes short launch and product videos.

To edit a video: create_asset_workspace, add the file with stage_asset (or an HTTP upload, see that tool), then trim_video, compress_video, resize_video, convert_video, join_videos, change_audio, burn_captions, extract_audio or extract_frames. Pass a finished job's id as the next tool's input to chain steps. The result is at the job's outputPath on this machine and at downloadPath over HTTP.

To make a new video:
1. Call review_video_brief with what the person has told you. Ask them its questions, all in one message, and call it again until ready is true.
2. Show the person the summary and a storyboard, and wait for their approval before rendering.
3. Call create_asset_workspace, or create_repo_workspace for a GitHub repo. Add the logo, screenshots and music. Files the person gave only as inspiration are role "reference".
4. Read the skill with get_skill_instructions. For a Motionboard recipe, copy its source project into video/ with copy_skill_files and adapt it.
5. Run check_video_project and fix its errors, then start_render_job. Poll get_render_job.
6. Look at inspect_video_frames before delivering: text must be readable and nothing cut off.

Use only facts the person or their repo gave you. Do not invent numbers, quotes or customers.`;

export function createMcpServer(ctx: AppContext): McpServer {
  const server = new McpServer(
    {
      name: "video-skills-mcp",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      instructions: INSTRUCTIONS,
    }
  );

  registerBriefTool(server);
  registerSkillTools(server, ctx.registry, ctx.config);
  registerWorkspaceTools(server, ctx.workspaces, ctx.renderJobs, ctx.config);
  registerMediaTools(server, ctx.renderJobs, ctx.config);
  registerRenderTools(server, ctx.workspaces, ctx.renderJobs, ctx.config);
  registerResources(server, ctx.registry, ctx.workspaces, ctx.renderJobs);
  registerPrompts(server);

  return server;
}
