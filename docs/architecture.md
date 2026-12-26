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
| `src/server/` | MCP tools, resources and prompts |
| `src/transports/` | stdio and Streamable HTTP |
| `tests/` | Unit and end-to-end tests |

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
│       ├── video/           composition source
│       ├── repo/            cloned repo, repo workspaces only
│       ├── .agents/skills/  attached skills
│       └── .claude/skills/  links to attached skills
└── renders/
    └── <job-id>/
        ├── job.json
        ├── video.mp4
        └── frames/
```

State lives in plain files, so no database is needed. Run one server per data directory, because the render queue and HTTP sessions are held in memory.

## Skill installation

1. A preset ID resolves to its repository and recommended engine.
2. Local directories are copied directly.
3. Other sources go through `npx skills add`, falling back to a shallow `git clone`. Some presets always use Git.
4. Every `SKILL.md` found is registered. If there is none, the repository's README is wrapped as one.

## Repo analysis

For repo workspaces, the server reads package metadata and the start of the README, detects common frameworks, and counts hex colors in style and theme files. Images are ranked by name and location, so logos, mascots and screenshots are staged first. The video is written to `video/`, separate from the clone in `repo/`.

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

Jobs run first in, first out. After a successful render the server reads the video metadata, extracts four keyframes and uploads the file if cloud storage is configured. A problem in those later steps is logged without failing the job, since the video itself exists. Jobs interrupted by a restart are marked as failed.
