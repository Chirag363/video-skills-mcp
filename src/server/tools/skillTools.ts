import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SkillRegistry } from "../../skills/registry.js";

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

export function registerSkillTools(server: McpServer, registry: SkillRegistry): void {
  server.registerTool(
    "list_skill_catalog",
    {
      title: "List Video Skill Catalog",
      description:
        "Browse the built-in curated catalog of popular agent video skills (Mascot Launch Video, Motionboard, HyperFrames, Remotion, Brand Motion Design, Video Shotcraft, OpenMontage, Website-to-Video, etc.) and see which are already installed.",
      inputSchema: {
        category: z
          .string()
          .optional()
          .describe("Optional filter by category, style, or engine (e.g. 'hyperframes', 'remotion', 'launch-video', 'mascot')."),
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

  server.registerTool(
    "install_skill",
    {
      title: "Install Video Skill Dynamically",
      description:
        "Dynamically install one or more agent video skills from a catalog preset ID (e.g. 'hyperframes', 'motionboard', 'mascot-launch-video', 'remotion', 'website-to-video', 'openmontage'), a GitHub shorthand ('owner/repo' or 'owner/repo@skill'), a GitHub/Git URL, or a local path. Uses `npx skills add` with automatic `git clone` fallback.",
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
