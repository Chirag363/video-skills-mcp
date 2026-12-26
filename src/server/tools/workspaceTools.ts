import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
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

const assetInputSchema = z.object({
  name: z.string().min(1).describe("Target filename inside assets/, e.g. 'logo.svg' or 'hero.png'."),
  url: z.string().url().optional().describe("Public HTTP(S) URL to download the asset from."),
  base64: z.string().optional().describe("Base64-encoded binary payload (with or without data: URI prefix)."),
  textContent: z.string().optional().describe("Plain text or SVG XML content to save directly."),
  mimeType: z.string().optional().describe("Optional explicit MIME type."),
});

const brandKitSchema = z
  .object({
    primaryColor: z.string().optional(),
    secondaryColor: z.string().optional(),
    backgroundColor: z.string().optional(),
    textColor: z.string().optional(),
    fonts: z.array(z.string()).optional(),
    tone: z.string().optional(),
  })
  .optional();

export function registerWorkspaceTools(server: McpServer, workspaces: WorkspaceManager): void {
  server.registerTool(
    "create_asset_workspace",
    {
      title: "Create Asset-Driven Video Workspace (Case 1)",
      description:
        "Case 1 (Repo-less Conversational Mode): Create an isolated video workspace from conversational content, brief, brand kit, and assets (URLs, base64 images/audio, inline SVG/text) — no GitHub repository required.",
      inputSchema: {
        title: z.string().min(1).describe("Video or product title."),
        tagline: z.string().optional().describe("Short tagline or subtitle."),
        description: z.string().optional().describe("Product description or video concept."),
        script: z.string().optional().describe("Optional scene-by-scene script or narration."),
        targetDurationSec: z.number().positive().max(600).optional().describe("Desired video length in seconds (default 15)."),
        aspectRatio: z.enum(["16:9", "9:16", "1:1", "4:5"]).optional().describe("Target aspect ratio (default 16:9)."),
        websiteUrl: z.string().optional().describe("Optional website URL for reference."),
        styleNotes: z.string().optional().describe("Visual style, mood, pacing, or reference notes."),
        brand: brandKitSchema.describe("Optional brand colors, fonts, and tone."),
        assets: z.array(assetInputSchema).optional().describe("Initial assets to stage in assets/."),
        skills: z
          .array(z.string())
          .optional()
          .describe("Names of installed skills to attach into this workspace's .agents/skills/ folder."),
        workspaceId: z.string().optional().describe("Optional custom workspace ID."),
      },
    },
    async (params) => {
      try {
        const manifest = await workspaces.createAssetWorkspace({
          brief: {
            title: params.title,
            tagline: params.tagline,
            description: params.description,
            script: params.script,
            targetDurationSec: params.targetDurationSec,
            aspectRatio: params.aspectRatio,
            websiteUrl: params.websiteUrl,
            styleNotes: params.styleNotes,
            brand: params.brand,
          },
          assets: params.assets,
          skills: params.skills,
          workspaceId: params.workspaceId,
        });
        return jsonResult(manifest);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "create_repo_workspace",
    {
      title: "Hydrate GitHub Repo Workspace (Case 2)",
      description:
        "Case 2 (Remote Harness / GitHub MCP Bridge): Shallow-clone a GitHub repository into an isolated workspace on the MCP server, automatically analyze its README, package metadata, brand colors, and visual assets (logos/mascots/screenshots), and prepare a parallel `video/` directory so repo-oriented launch-video skills work even when your harness has no local clone.",
      inputSchema: {
        repoUrl: z
          .string()
          .min(1)
          .describe("GitHub shorthand ('owner/repo') or full repository URL."),
        ref: z.string().optional().describe("Optional branch or tag to clone."),
        subdir: z.string().optional().describe("Optional monorepo subdirectory to analyze."),
        githubToken: z
          .string()
          .optional()
          .describe("Optional GitHub token for private repositories (falls back to server GITHUB_TOKEN). Never logged or persisted."),
        title: z.string().optional().describe("Optional override for video title."),
        tagline: z.string().optional().describe("Optional tagline override."),
        description: z.string().optional().describe("Optional description override."),
        script: z.string().optional().describe("Optional custom script."),
        targetDurationSec: z.number().positive().max(600).optional(),
        aspectRatio: z.enum(["16:9", "9:16", "1:1", "4:5"]).optional(),
        styleNotes: z.string().optional(),
        brand: brandKitSchema,
        extraAssets: z
          .array(assetInputSchema)
          .optional()
          .describe("Optional additional assets to stage alongside repo assets."),
        skills: z
          .array(z.string())
          .optional()
          .describe("Names of installed skills to attach into this workspace."),
        copyTopAssetsLimit: z
          .number()
          .int()
          .min(0)
          .max(30)
          .optional()
          .describe("Max number of top detected repo images/SVGs to auto-copy into assets/ (default 8)."),
        workspaceId: z.string().optional(),
      },
    },
    async (params) => {
      try {
        const manifest = await workspaces.createRepoWorkspace({
          repoUrl: params.repoUrl,
          ref: params.ref,
          subdir: params.subdir,
          githubToken: params.githubToken,
          briefOverrides: {
            ...(params.title ? { title: params.title } : {}),
            ...(params.tagline ? { tagline: params.tagline } : {}),
            ...(params.description ? { description: params.description } : {}),
            ...(params.script ? { script: params.script } : {}),
            ...(params.targetDurationSec ? { targetDurationSec: params.targetDurationSec } : {}),
            ...(params.aspectRatio ? { aspectRatio: params.aspectRatio } : {}),
            ...(params.styleNotes ? { styleNotes: params.styleNotes } : {}),
            ...(params.brand ? { brand: params.brand } : {}),
          },
          extraAssets: params.extraAssets,
          skills: params.skills,
          copyTopAssetsLimit: params.copyTopAssetsLimit,
          workspaceId: params.workspaceId,
        });
        return jsonResult(manifest);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "attach_skill_to_workspace",
    {
      title: "Attach Installed Skill to Workspace",
      description:
        "Link/copy an installed skill into a workspace's `.agents/skills/` and `.claude/skills/` folders so skill helper scripts can locate their bundled assets.",
      inputSchema: {
        workspaceId: z.string().min(1),
        skillName: z.string().min(1),
      },
    },
    async ({ workspaceId, skillName }) => {
      try {
        const manifest = workspaces.attachSkill(workspaceId, skillName);
        return jsonResult({
          workspaceId: manifest.id,
          attachedSkills: manifest.attachedSkills,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "stage_asset",
    {
      title: "Stage Asset into Workspace",
      description:
        "Add a new asset (logo, screenshot, mascot image, font, audio, SVG, JSON) into a workspace's `assets/` directory from a URL, base64 payload, or inline text.",
      inputSchema: {
        workspaceId: z.string().min(1),
        asset: assetInputSchema,
      },
    },
    async ({ workspaceId, asset }) => {
      try {
        const staged = await workspaces.stageAsset(workspaceId, asset);
        return jsonResult(staged);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "list_workspaces",
    {
      title: "List Active Workspaces",
      description: "List all active video workspaces (both Case 1 asset workspaces and Case 2 hydrated repo workspaces).",
      inputSchema: {},
    },
    async () => {
      try {
        const list = workspaces.listWorkspaces().map((w) => ({
          id: w.id,
          mode: w.mode,
          title: w.brief.title,
          repoUrl: w.repoAnalysis?.repoUrl,
          attachedSkills: w.attachedSkills,
          assetCount: w.assets.length,
          updatedAt: w.updatedAt,
        }));
        return jsonResult({ count: list.length, workspaces: list });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "get_workspace_info",
    {
      title: "Get Workspace Manifest & Repo Analysis",
      description: "Retrieve the full manifest, brief, staged assets, and (for Case 2) extracted GitHub repo analysis for a workspace.",
      inputSchema: {
        workspaceId: z.string().min(1),
      },
    },
    async ({ workspaceId }) => {
      try {
        return jsonResult(workspaces.getWorkspace(workspaceId));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "delete_workspace",
    {
      title: "Delete Workspace",
      description: "Delete a workspace and reclaim disk space.",
      inputSchema: {
        workspaceId: z.string().min(1),
      },
    },
    async ({ workspaceId }) => {
      try {
        const deleted = workspaces.deleteWorkspace(workspaceId);
        return jsonResult({ workspaceId, deleted });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "list_workspace_files",
    {
      title: "List Workspace Files",
      description:
        "List files inside a workspace (e.g. `repo/`, `assets/`, or `video/`). Useful for inspecting cloned repo structure or authored video files.",
      inputSchema: {
        workspaceId: z.string().min(1),
        subdir: z.string().optional().describe("Subdirectory relative to workspace root (default '.')."),
        maxFiles: z.number().int().min(1).max(1000).optional(),
      },
    },
    async ({ workspaceId, subdir, maxFiles }) => {
      try {
        const files = workspaces.listFiles(workspaceId, subdir ?? ".", maxFiles ?? 300);
        return jsonResult({ workspaceId, subdir: subdir ?? ".", count: files.length, files });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "read_workspace_file",
    {
      title: "Read Workspace File",
      description: "Read a text file inside the workspace (e.g. `repo/README.md`, `brief.json`, or `video/index.html`).",
      inputSchema: {
        workspaceId: z.string().min(1),
        filePath: z.string().min(1).describe("Path relative to workspace root."),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
      },
    },
    async ({ workspaceId, filePath, startLine, endLine }) => {
      try {
        const res = workspaces.readFile(workspaceId, filePath, startLine, endLine);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "write_workspace_file",
    {
      title: "Write Workspace File",
      description:
        "Create or overwrite a file inside the workspace (typically under `video/`, such as `video/index.html`, `video/src/MainVideo.tsx`, or custom scripts).",
      inputSchema: {
        workspaceId: z.string().min(1),
        filePath: z.string().min(1).describe("Path relative to workspace root (e.g. 'video/index.html')."),
        content: z.string().describe("Full file contents."),
      },
    },
    async ({ workspaceId, filePath, content }) => {
      try {
        const res = workspaces.writeFile(workspaceId, filePath, content);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "edit_workspace_file",
    {
      title: "Edit Workspace File (Find & Replace)",
      description: "Perform targeted find-and-replace edits on an existing workspace file.",
      inputSchema: {
        workspaceId: z.string().min(1),
        filePath: z.string().min(1),
        findText: z.string().min(1),
        replaceText: z.string(),
        replaceAll: z.boolean().optional(),
      },
    },
    async ({ workspaceId, filePath, findText, replaceText, replaceAll }) => {
      try {
        const res = workspaces.editFile(workspaceId, filePath, findText, replaceText, replaceAll ?? false);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
}
