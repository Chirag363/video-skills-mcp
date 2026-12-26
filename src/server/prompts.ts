import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "create_conversational_video",
    {
      title: "Create Conversational Video (Case 1: No GitHub Repo)",
      description:
        "Guided workflow for generating a video directly from conversational content, brand kit, and assets using any installed video skill.",
      argsSchema: {
        topic: z.string().describe("What the video is about (product, story, announcement, or explainer)."),
        skillName: z.string().optional().describe("Preferred video skill or style preset (e.g. 'hyperframes', 'motionboard', 'mascot-launch-video')."),
        aspectRatio: z.string().optional().describe("Aspect ratio such as 16:9, 9:16, or 1:1."),
      },
    },
    async ({ topic, skillName, aspectRatio }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Create a video for: ${topic}`,
              skillName ? `Preferred skill/style: ${skillName}` : "Pick the best-fitting skill from `list_installed_skills` or `list_skill_catalog`.",
              aspectRatio ? `Aspect ratio: ${aspectRatio}` : "Default aspect ratio: 16:9",
              "",
              "Follow this Case 1 (repo-less) workflow:",
              "1. Check `list_installed_skills` (and `install_skill` from `list_skill_catalog` if the desired skill is not yet installed).",
              "2. Call `get_skill_instructions` for the selected skill (and `read_skill_file` for any relevant shot recipes/references).",
              "3. Call `create_asset_workspace` with the brief, brand kit, and any user-provided assets (URLs, SVGs, images, audio).",
              "4. Call `scaffold_video_project` using the skill's recommended engine (`hyperframes`, `html-playwright`, `remotion`, or `openmontage`).",
              "5. Author the composition files in `video/` with `write_workspace_file` / `edit_workspace_file`, referencing staged assets via `../assets/<filename>`.",
              "6. Call `start_render_job` (poll `get_render_job` until completed).",
              "7. Call `inspect_video_frames` to visually QA keyframes, iterate if needed, and share the final preview & download links.",
            ].join("\n"),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "create_repo_launch_video",
    {
      title: "Create Product Launch Video from GitHub Repo (Case 2: Remote Harness)",
      description:
        "Guided workflow for harnesses without a local repo clone: hydrates the GitHub repo on the MCP server, extracts brand & visual assets, and renders a launch video using a video skill.",
      argsSchema: {
        repoUrl: z.string().describe("GitHub repository URL or 'owner/repo'."),
        skillName: z.string().optional().describe("Preferred launch-video skill (e.g. 'motionboard', 'mascot-launch-video', 'hyperframes', 'remotion')."),
        focus: z.string().optional().describe("Optional focus areas, target audience, or launch messaging."),
      },
    },
    async ({ repoUrl, skillName, focus }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Create a product launch video for GitHub repository: ${repoUrl}`,
              skillName ? `Preferred skill: ${skillName}` : "Pick a launch-video skill from `list_installed_skills` / `list_skill_catalog`.",
              focus ? `Additional messaging/focus: ${focus}` : "",
              "",
              "Follow this Case 2 (remote GitHub hydration) workflow:",
              "1. Ensure the desired video skill is installed (`list_installed_skills` / `install_skill`) and read its workflow via `get_skill_instructions`.",
              "2. Call `create_repo_workspace` with `repoUrl` so the MCP server clones the repo locally, extracts README/package metadata, detects brand colors, and stages logos/screenshots into `assets/`.",
              "3. Inspect additional repo files with `list_workspace_files` / `read_workspace_file` (under `repo/`) if needed to capture accurate product features and UI copy.",
              "4. Call `scaffold_video_project` and author the launch video inside `video/` following the skill's SKILL.md.",
              "5. Render with `start_render_job`, poll `get_render_job`, visually verify with `inspect_video_frames`, refine if needed, and deliver the final download/preview links.",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        },
      ],
    })
  );
}
