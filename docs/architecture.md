# Architecture

The connected model makes the creative decisions. The server supplies skills, files, rendering and feedback.

## Source layout

| Path | Responsibility |
| --- | --- |
| `src/index.ts` | Entry point |
| `src/config.ts` | Environment and command-line settings |
| `src/types.ts` | Shared types |
| `src/catalog/` | Preset skill catalog |
| `src/skills/` | Skill parsing, installation and registry |
| `src/workspaces/` | Workspaces, repo analysis and path checks |
| `src/render/` | Engines, job queue and storage |
| `src/media/` | Reading media files and building the processing steps |
| `src/server/` | MCP tools, resources, prompts, and per-agent access |
| `src/transports/` | stdio and Streamable HTTP |
| `src/process.ts`, `src/childEnv.ts` | Running and stopping commands, and what they may see |
| `src/net.ts`, `src/git.ts` | Downloads and repository clones |
| `src/ffmpeg.ts`, `src/memory.ts` | Shared FFmpeg settings, and how much memory is free |
| `bridge/` | File bridge that runs next to an agent |
| `scripts/` | Prepares skills and fonts for the Docker image |
| `tests/` | Unit, end-to-end and real render tests |

## Data directory

```text
data/
├── skills/
│   ├── registry.json
│   └── <skill>/SKILL.md
├── workspaces/
│   └── <workspace-id>/
│       ├── manifest.json
│       ├── brief.json
│       ├── assets/          staged media
│       ├── references/      style references, not usable in the video
│       ├── video/           composition source
│       ├── repo/            cloned repo, repo workspaces only
│       ├── .agents/skills/  attached skills
│       └── .claude/skills/  links to attached skills
└── renders/
    └── <job-id>/
        ├── job.json
        ├── video.mp4       or another result, such as audio.mp3
        └── frames/
```

With a keys file, each agent has its own `workspaces/` and `renders/` under `data/agents/<agent>/`.

State lives in plain files, so no database is needed. Run one server per data directory, because the render queue and HTTP sessions are held in memory.

## Skills

The Docker image contains Motionboard and the HyperFrames skills, pinned by commit and unchanged. They are read in place and cannot be removed. The server adds its own notes when a model asks for a skill's instructions, for example which tool replaces which command.

More can be installed with `ALLOW_SKILL_INSTALL=true` or `PREINSTALL_SKILLS`:

1. A preset ID resolves to its repository and recommended engine.
2. Local directories are copied directly, over stdio only.
3. Other sources are copied from a shallow `git clone`. Nothing from the skill is run.
4. Every `SKILL.md` found is registered. If there is none, the repository's README is wrapped as one. A name that is already taken by another source gets a suffix.

## Repo analysis

For repo workspaces, the server reads package metadata and the start of the README, detects common frameworks, and counts hex colors in style and theme files. Images are ranked by name and location, so logos, mascots and screenshots are staged first. The video is written to `video/`, separate from the clone in `repo/`.

## Memory

- One job runs at a time, and it waits until enough memory is free.
- Uploads, downloads and FFmpeg input are streamed. Finished jobs are read from disk when asked for.
- Processing copies the video stream when the result is still correct, and limits FFmpeg's threads and look-ahead.
- Browser renders send one JPEG frame at a time to FFmpeg, and restart the browser every 300 frames.
- The S3 library is loaded only when a file is uploaded.

## Render lifecycle

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running
    queued --> cancelled
    running --> completed
    running --> failed
    running --> cancelled
```

Jobs run first in, first out, in one queue for all agents. Each command gets its own temporary folder. On a timeout or cancel, the command and every process it started are stopped, and the folder is deleted.

`check_video_project` works on a temporary copy of the project that loads GSAP from the installed HyperFrames package, so it needs no internet access.

 After a successful render the server adds the music track if there is one, reads the video metadata, extracts four keyframes and uploads the file if cloud storage is configured. A problem in those later steps is logged without failing the job, since the video itself exists. Jobs interrupted by a restart are marked as failed.
