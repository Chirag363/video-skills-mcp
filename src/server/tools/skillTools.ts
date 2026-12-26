import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ServerConfig } from "../../config.js";
import { SkillRegistry } from "../../skills/registry.js";
import { errorResult, jsonResult } from "./results.js";

/** Skills are written for an agent with its own terminal, so say how their steps map to this server. */
const serverNotes = (shell: boolean): string => `Using this skill on this server:
- ${shell
    ? "Its scripts can be run with run_workspace_command after attach_skill_to_workspace, which copies the skill to `.agents/skills/` in the workspace."
    : "There is no shell here."} Prefer the matching tool: \`hyperframes check\` is check_video_project, \`hyperframes render\` is start_render_job (engine hyperframes), \`snapshot\` is inspect_video_frames.
- HyperFrames, GSAP and the common fonts are already installed. Skip version checks, installs, telemetry notes, Studio previews and \`curl\` downloads.
- Motionboard recipe sources are inside the skill: copy \`source/<video>\` with copy_skill_files instead of downloading it. Its music and sound effects are in \`film/music\` and \`film/sfx\`.
- Rendering uses the processor, not a graphics card. three.js and WebGL recipes work but can take many minutes and several GB of memory, so choose a CSS, SVG or 2D canvas recipe unless the person wants that look.
- Build a multi-shot film as scenes on one timeline in a single project, or render the shots separately and use join_videos.
- Staged assets are at \`assets/<file>\` inside a HyperFrames project.`;

export function registerSkillTools(server: McpServer, registry: SkillRegistry, config: ServerConfig): void {
  server.registerTool(
    "list_skill_catalog",
    {
      title: "List Video Skill Catalog",
      description:
        "Browse known video skills, their licences and what they need, and see which are installed. `tested` marks the ones rendered end to end with this server.",
      inputSchema: {
        category: z
          .string()
          .optional()
          .describe("Optional filter by category, style, or engine (e.g. 'hyperframes', 'launch-video')."),
      },
    },
    async ({ category }) => {
      try {
        const items = registry.listCatalog(category);
        return jsonResult({ count: items.length, catalog: items });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "list_installed_skills",
    {
      title: "List Installed Video Skills",
      description:
        "List all video skills currently installed on this MCP server, including their descriptions, inferred rendering engines, and available supporting files.",
      inputSchema: {},
    },
    async () => {
      try {
        const installed = registry.listInstalled().map((s) => ({
          name: s.name,
          description: s.description,
          engineHint: s.engineHint,
          source: s.source,
          presetId: s.presetId,
          installedAt: s.installedAt,
          fileCount: s.files.length,
        }));
        return jsonResult({ count: installed.length, skills: installed });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  if (config.allowSkillInstall) {
    server.registerTool(
      "install_skill",
      {
        title: "Install Video Skill Dynamically",
        description:
          "Dynamically install one or more agent video skills from a catalog preset ID (e.g. 'hyperframes', 'motionboard'), a GitHub shorthand ('owner/repo' or 'owner/repo@skill'), a GitHub/Git URL, or a local path (stdio only). It is copied from Git and none of its code is run.",
        inputSchema: {
          source: z
            .string()
            .min(1)
            .describe("Preset ID, GitHub shorthand ('owner/repo' or 'owner/repo@skill'), full git/GitHub URL, or local directory path."),
          skillFilter: z
            .string()
            .optional()
            .describe("Optional specific skill name when installing from a multi-skill repository (equivalent to `--skill <name>`)."),
          subpath: z
            .string()
            .optional()
            .describe("Optional subdirectory inside the repository containing the skill."),
          force: z
            .boolean()
            .optional()
            .describe("Overwrite existing skill if already installed (default: true)."),
        },
      },
      async ({ source, skillFilter, subpath, force }) => {
        try {
          const result = await registry.installSkill({
            source,
            skillFilter,
            subpath,
            force,
          });
          return jsonResult({
            methodUsed: result.methodUsed,
            sourceResolved: result.sourceResolved,
            warnings: result.warnings,
            installed: result.installed.map((s) => ({
              name: s.name,
              description: s.description,
              engineHint: s.engineHint,
              fileCount: s.files.length,
            })),
          });
        } catch (err) {
          return errorResult(err);
        }
      }
    );

    server.registerTool(
      "remove_skill",
      {
        title: "Remove Installed Skill",
        description: "Uninstall a previously installed video skill from the MCP server.",
        inputSchema: {
          skillName: z.string().min(1).describe("Name of the installed skill to remove."),
        },
      },
      async ({ skillName }) => {
        try {
          const removed = registry.removeSkill(skillName);
          return jsonResult({ skillName, removed });
        } catch (err) {
          return errorResult(err);
        }
      }
    );
  }

  server.registerTool(
    "get_skill_instructions",
    {
      title: "Get Skill SKILL.md & File Index",
      description:
        "Load the full SKILL.md instructions and file index for an installed video skill so you can author the video following its exact workflow, motion grammar, and recipes.",
      inputSchema: {
        skillName: z.string().min(1).describe("Name of the installed skill."),
      },
    },
    async ({ skillName }) => {
      try {
        const { skill, content, files } = registry.getSkillInstructions(skillName);
        const header = [
          `# Skill: ${skill.name}`,
          `Engine Hint: ${skill.engineHint}`,
          `Source: ${skill.source}`,
          `Files (${files.length}): ${files.slice(0, 60).join(", ")}${files.length > 60 ? " ..." : ""}`,
          "",
          serverNotes(config.allowUnsafeTools),
          "",
          "---",
          "",
          content,
        ].join("\n");
        return {
          content: [{ type: "text" as const, text: header }],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "read_skill_file",
    {
      title: "Read Supporting Skill File",
      description:
        "Read a specific supporting file (shot recipe, reference guide, script, or template) inside an installed skill directory.",
      inputSchema: {
        skillName: z.string().min(1).describe("Name of the installed skill."),
        filePath: z
          .string()
          .min(1)
          .describe("Relative path inside the skill folder (from get_skill_instructions file list)."),
      },
    },
    async ({ skillName, filePath }) => {
      try {
        const file = registry.readSkillFile(skillName, filePath);
        return jsonResult(file);
      } catch (err) {
        return errorResult(err);
      }
    }
  );
}
