import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RenderJobManager } from "../render/runner.js";
import { SkillRegistry } from "../skills/registry.js";
import { WorkspaceManager } from "../workspaces/manager.js";

export function registerResources(
  server: McpServer,
  registry: SkillRegistry,
  workspaces: WorkspaceManager,
  renderJobs: RenderJobManager
): void {
  server.registerResource(
    "skill-catalog",
    "videoskills://catalog",
    {
      title: "Curated Video Skill Catalog",
      description: "Preset catalog of popular agent video skills and their install status.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(registry.listCatalog(), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    "installed-skills",
    "videoskills://skills",
    {
      title: "Installed Video Skills",
      description: "All video skills currently installed on this MCP server.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(registry.listInstalled(), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    "skill-instructions",
    new ResourceTemplate("videoskills://skills/{name}", {
      list: async () => ({
        resources: registry.listInstalled().map((s) => ({
          uri: `videoskills://skills/${encodeURIComponent(s.name)}`,
          name: s.name,
          description: s.description,
          mimeType: "text/markdown",
        })),
      }),
    }),
    {
      title: "Skill SKILL.md",
      description: "Full SKILL.md instructions for an installed video skill.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const name = decodeURIComponent(String(variables.name));
      const { content } = registry.getSkillInstructions(name);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: content,
          },
        ],
      };
    }
  );

  server.registerResource(
    "workspaces-list",
    "videoskills://workspaces",
    {
      title: "Active Video Workspaces",
      description: "List of active Case 1 (asset) and Case 2 (GitHub repo) video workspaces.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(workspaces.listWorkspaces(), null, 2),
        },
      ],
    })
  );

  server.registerResource(
    "workspace-manifest",
    new ResourceTemplate("videoskills://workspaces/{id}/manifest", {
      list: async () => ({
        resources: workspaces.listWorkspaces().map((w) => ({
          uri: `videoskills://workspaces/${encodeURIComponent(w.id)}/manifest`,
          name: `${w.id} (${w.mode})`,
          description: w.brief.title,
          mimeType: "application/json",
        })),
      }),
    }),
    {
      title: "Workspace Manifest",
      description: "Full brief, staged assets, and optional repo analysis for a workspace.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const id = decodeURIComponent(String(variables.id));
      const manifest = workspaces.getWorkspace(id);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(manifest, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    "render-jobs",
    "videoskills://renders",
    {
      title: "Recent Render Jobs",
      description: "Summary of recent video render jobs and output URLs.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(
            renderJobs.listJobs().map((j) => ({ ...j, mediaToken: undefined })),
            null,
            2
          ),
        },
      ],
    })
  );
}
