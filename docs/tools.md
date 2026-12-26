# Tools, resources and prompts

## Typical flow

1. `list_skill_catalog`, then `install_skill`
2. `get_skill_instructions`, and `read_skill_file` for recipes it references
3. `create_asset_workspace` or `create_repo_workspace`
4. `scaffold_video_project`
5. `write_workspace_file` / `edit_workspace_file` to author the composition in `video/`
6. `start_render_job`, then poll `get_render_job`
7. `inspect_video_frames`, refine, and render again if needed

## Skills

| Tool | Purpose |
| --- | --- |
| `list_skill_catalog` | Browse presets and see which are installed. Optional `category` filter. |
| `list_installed_skills` | List skills installed on the server. |
| `install_skill` | Install from a preset ID, `owner/repo`, `owner/repo@skill`, a Git URL or a local directory. |
| `remove_skill` | Uninstall a skill. |
| `get_skill_instructions` | Return a skill's `SKILL.md` and file list. |
| `read_skill_file` | Read a supporting file, up to 128 KB. |

## Workspaces

| Tool | Purpose |
| --- | --- |
| `create_asset_workspace` | Create a workspace from a brief, brand kit and assets. |
| `create_repo_workspace` | Shallow-clone a repo, analyze it and stage its top visuals (8 by default). |
| `attach_skill_to_workspace` | Make an installed skill available inside the workspace. |
| `stage_asset` | Add an asset from a URL, base64 or inline text/SVG. |
| `list_workspaces` | List workspaces. |
| `get_workspace_info` | Return the manifest, brief, assets and repo analysis. |
| `delete_workspace` | Delete a workspace and its files. |
| `list_workspace_files` | List files, up to 300 by default. |
| `read_workspace_file` | Read a text file, up to 256 KB, with an optional line range. |
| `write_workspace_file` | Create or overwrite a file. |
| `edit_workspace_file` | Find and replace within a file. |

Supported aspect ratios are `16:9` (default), `9:16`, `1:1` and `4:5`.

## Rendering

| Tool | Purpose |
| --- | --- |
| `scaffold_video_project` | Create starter files in `video/` for an engine. |
| `start_render_job` | Queue a render. Waits 2 seconds by default (`waitMs`, max 60000), then returns the job. |
| `get_render_job` | Return status, logs, metadata and output links. |
| `list_render_jobs` | List jobs, optionally for one workspace. |
| `cancel_render_job` | Cancel a queued or running job. |
| `inspect_video_frames` | Return PNG keyframes as images. Pass up to 8 `timestampsSec` to choose frames. |
| `run_workspace_command` | Run a shell command in the workspace, in `video/` by default. |

### Engines

| Engine | Default entry | Notes |
| --- | --- | --- |
| `hyperframes` | Engine default | Runs `npx hyperframes render`. |
| `remotion` | `src/index.ts` | Composition `MainVideo`. Run `npm install` in `video/` first. |
| `html-playwright` | `index.html` | Captures frames by seeking `window.__seekTo(t)` or the GSAP global timeline. |
| `ffmpeg` | None | Pass arguments with `extraArgs`. Without them it renders a solid color card. |
| `openmontage`, `custom` | None | Requires `customCommand`, which must write to `$OUTPUT_VIDEO_PATH`. |

## Resources

| URI | Content |
| --- | --- |
| `videoskills://catalog` | Preset catalog |
| `videoskills://skills` | Installed skills |
| `videoskills://skills/{name}` | A skill's `SKILL.md` |
| `videoskills://workspaces` | Workspaces |
| `videoskills://workspaces/{id}/manifest` | A workspace manifest |
| `videoskills://renders` | Render jobs |

## Prompts

| Prompt | Arguments |
| --- | --- |
| `create_conversational_video` | `topic`, optional `skillName`, `aspectRatio` |
| `create_repo_launch_video` | `repoUrl`, optional `skillName`, `focus` |
