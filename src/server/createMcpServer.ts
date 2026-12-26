import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ServerConfig } from "../config.js";
import { RenderJobManager } from "../render/runner.js";
import { MediaStorage } from "../render/storage.js";
import { SkillRegistry } from "../skills/registry.js";
import { WorkspaceManager } from "../workspaces/manager.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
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

export function createAppContext(config: ServerConfig): AppContext {
  const registry = new SkillRegistry(config);
  const workspaces = new WorkspaceManager(config, registry);
  const storage = new MediaStorage(config);
  const renderJobs = new RenderJobManager(config, workspaces, storage);
  return { config, registry, workspaces, storage, renderJobs };
}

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
    }
  );

  registerSkillTools(server, ctx.registry);
  registerWorkspaceTools(server, ctx.workspaces);
  registerRenderTools(server, ctx.workspaces, ctx.renderJobs);
  registerResources(server, ctx.registry, ctx.workspaces, ctx.renderJobs);
  registerPrompts(server);

  return server;
}
