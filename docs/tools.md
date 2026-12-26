# Tools, resources and prompts

## Editing a video

1. `create_asset_workspace`
2. Add the video: `stage_asset`, an [HTTP upload](configuration.md#http-endpoints) or the [file bridge](deployment.md#file-bridge)
3. A processing tool. Pass the ID of a finished job as `input` to work on its result.
4. Fetch the file from the job's `downloadPath`, or `outputPath` on the same machine

## Making a new video

1. `review_video_brief` until it says the brief is ready
2. Show the person the summary and a storyboard, and wait for approval
3. `create_asset_workspace` or `create_repo_workspace`, then add the logo, screenshots and music
4. `get_skill_instructions`, then `copy_skill_files` for a recipe or `scaffold_video_project` for a blank start
5. `write_workspace_file` / `edit_workspace_file` to author the composition in `video/`
6. `check_video_project`, then `start_render_job` and poll `get_render_job`
7. `inspect_video_frames`, refine, and render again if needed

The server gives the model these steps as instructions. It does not enforce the approval in step 2.

Tools marked **\*** need [`ALLOW_UNSAFE_TOOLS=true`](configuration.md#security), and those marked **†** need `ALLOW_SKILL_INSTALL=true`.

## Brief

| Tool | Purpose |
| --- | --- |
| `review_video_brief` | Return what is missing from the brief and the questions to ask. Every number or quote needs a source. |

## Skills

| Tool | Purpose |
| --- | --- |
| `list_skill_catalog` | Browse presets with their licence and requirements. `tested` marks those rendered with this server. |
| `list_installed_skills` | List skills on the server. |
| `get_skill_instructions` | Return a skill's `SKILL.md`, its file list and notes for using it here. |
| `read_skill_file` | Read a supporting file, up to 128 KB. |
| `install_skill` **†** | Install from a preset ID, `owner/repo`, `owner/repo@skill`, or a Git URL. |
| `remove_skill` **†** | Uninstall a skill. Built-in skills stay. |

## Workspaces

| Tool | Purpose |
| --- | --- |
| `create_asset_workspace` | Create a workspace from a brief, brand kit and assets. |
| `create_repo_workspace` | Shallow-clone a GitHub repo, analyze it and stage its top visuals (8 by default). |
| `attach_skill_to_workspace` | Link a skill to the workspace. |
| `copy_skill_files` | Copy files from a skill, such as a recipe project or a music track. |
| `stage_asset` | Add a file from a public URL, an earlier job, inline text/SVG, base64, or a path on this machine (stdio only). |
| `list_workspaces` | List workspaces. |
| `get_workspace_info` | Return the manifest, brief, assets and repo analysis. |
| `delete_workspace` | Delete a workspace, its files and its renders. |
| `list_workspace_files` | List files, up to 300 by default. |
| `read_workspace_file` | Read a text file, up to 256 KB, with an optional line range. |
| `write_workspace_file` | Create or overwrite a file. |
| `edit_workspace_file` | Find and replace within a file. |

Assets with the role `reference` are for style only. They go to `references/`, which a video cannot load from.

Aspect ratios are `16:9` (default), `9:16`, `1:1` and `4:5`. Motionboard recipes are designed for 16:9.

## Processing

Each tool runs as a job in the render queue. Poll `get_render_job` for the result.

| Tool | Options | Notes |
| --- | --- | --- |
| `get_media_info` | | Length, size, resolution, frame rate and codecs. Answers at once. |
| `trim_video` | `startSec`, `endSec` | Copies without re-encoding when the start is on a keyframe |
| `compress_video` | `quality`, or `targetSizeMB`; `maxResolution` | A target size also lowers the resolution when needed |
| `resize_video` | `aspectRatio` or `width`/`height`; `fit`, `position`, `padColor` | Crops or adds bars. Never enlarges to reach a shape. |
| `convert_video` | `format`: `mp4`, `mov`, `mkv`, `webm`, `gif` | GIFs up to 30 s |
| `join_videos` | `inputs`, plus the options of `resize_video` | Copies when the clips match |
| `change_audio` | `mode`: `replace`, `mix`, `remove`; `audio`, volumes, `startSec`, `loop`, `fadeOut` | The picture is not re-encoded |
| `burn_captions` | `subtitles`, `size`, `position` | `.srt`, `.vtt` or `.ass` |
| `extract_audio` | `format`: `mp3`, `m4a`, `wav` | |
| `extract_frames` | `timestampsSec` or `everySec`; `format`, `maxWidth` | Up to 60 stills, listed under `keyframes` |

HDR video is converted to normal colours when it is re-encoded, and rotated phone clips come out upright.

## Rendering

| Tool | Purpose |
| --- | --- |
| `scaffold_video_project` | Create starter files in `video/` for an engine. |
| `check_video_project` | Run HyperFrames' own check for errors, layout and contrast. |
| `start_render_job` | Queue a render. Waits 2 seconds by default (`waitMs`, max 60000), then returns the job. |
| `get_render_job` | Return status, logs, metadata, render time and output links. |
| `list_render_jobs` | List jobs, optionally for one workspace. |
| `cancel_render_job` | Stop a job and every process it started. |
| `inspect_video_frames` | Return keyframes as small JPEG images. Pass up to 8 `timestampsSec` to choose frames. |
| `run_workspace_command` **\*** | Run a shell command in the workspace, in `video/` by default. |

`quality: "draft"` is for checking: it renders at half size or lower quality and is faster.

Pass `audio` to `start_render_job` to lay one music track under the video, with a start point, volume and fade-out.

### Engines

| Engine | Default entry | Notes |
| --- | --- | --- |
| `hyperframes` | `index.html` | Pinned version, installed with the server. Assets are at `assets/<file>`. |
| `html-playwright` | `index.html` | Captures frames by seeking `window.__seekTo(t)` or the GSAP global timeline. Assets are at `../assets/<file>`. |
| `remotion` **\*** | `src/index.ts` | Composition `MainVideo`. The Docker image has the packages; elsewhere run `npm install` in the project. For-profit organisations with more than 3 employees need a [paid licence](https://remotion.dev/license). |
| `ffmpeg` **\*** | None | Pass arguments with `extraArgs`. Without them it renders a solid color card. |
| `openmontage`, `custom` **\*** | None | Requires `customCommand`, which must write to `$OUTPUT_VIDEO_PATH`. |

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
