import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "create_conversational_video",
    {
      title: "Create Conversational Video",
      description:
        "Guided workflow for generating a video directly from conversational content, brand kit, and assets using any installed video skill.",
      argsSchema: {
        topic: z.string().describe("What the video is about (product, story, announcement, or explainer)."),
        skillName: z.string().optional().describe("Preferred video skill or style preset (e.g. 'motionboard')."),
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
              "1. Call `review_video_brief` with what is known. Ask me its questions in one message, then call it again until it is ready.",
              "2. Read the skill with `get_skill_instructions`, then show me the summary and a storyboard. Wait for my approval.",
              "3. Call `create_asset_workspace` and add the logo, screenshots and music.",
              "4. Build the video in `video/`, run `check_video_project` and fix its errors.",
              "5. Call `start_render_job`, poll `get_render_job`, and look at `inspect_video_frames` before delivering.",
            ].join("\n"),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "create_repo_launch_video",
    {
      title: "Create Product Launch Video from GitHub Repo",
      description:
        "Guided workflow for harnesses without a local repo clone: clones the GitHub repo on the server, finds its brand and visual assets, and renders a launch video.",
      argsSchema: {
        repoUrl: z.string().describe("GitHub repository URL or 'owner/repo'."),
        skillName: z.string().optional().describe("Preferred launch-video skill (e.g. 'motionboard')."),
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
              "1. Call `create_repo_workspace`, then read the README and the main screens under `repo/`.",
              "2. Call `review_video_brief` with what the repo already answers. Ask me only for the rest.",
              "3. Read the skill with `get_skill_instructions`, then show me the summary and a storyboard. Wait for my approval.",
              "4. Build the video in `video/`, run `check_video_project` and fix its errors.",
              "5. Call `start_render_job`, poll `get_render_job`, and look at `inspect_video_frames` before delivering.",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        },
      ],
    })
  );
}
