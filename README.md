# video-skills-mcp

An MCP server that lets an AI model edit videos and make new ones. It trims, compresses, reshapes and joins clips, and it makes launch and product videos from a brief or a GitHub repo. It runs on your own machine or server, with no graphics card, and is built to use little memory.

The model you are already chatting with does the creative work, so the server needs no LLM API key of its own.

- **34 tools, 6 resources and 2 guided prompts** over stdio or Streamable HTTP, plus 3 optional tools
- **Video processing**: trim, compress, resize, convert, join, change audio, burn in captions, extract audio and stills
- **12 video skills in the catalog**, two of them built into the Docker image: [Motionboard](https://github.com/krisyangdev/motionboard) shot recipes and the official [HyperFrames](https://github.com/heygen-com/hyperframes) skills
- **Render engines**: HyperFrames and HTML + Playwright, and optionally Remotion, OpenMontage and your own commands
- **Low memory use**: about 45 MB when idle and under 600 MB for a 1080p render
- **Visual QA** through a composition check and keyframes returned as images
- **Private by default**: a key per agent, separate files per agent, no shell unless you allow it, and a port open to your machine only

## How it works

```mermaid
flowchart LR
    A[MCP client] -->|stdio or HTTP| B[video-skills-mcp]
    B --> C[Skill registry]
    B --> D[Workspaces]
    B --> E[Render queue]
    C -->|SKILL.md| A
    D --> E
    E --> F[MP4 + keyframes]
    F -->|inspect and iterate| A
```

There are two ways to start a new video:

| | From a conversation | From a GitHub repo |
| --- | --- | --- |
| Tool | `create_asset_workspace` | `create_repo_workspace` |
| Input | Brief, script, brand kit, images, audio, SVGs | `owner/repo` or a GitHub URL |
| Server does | Stages your assets | Clones the repo, reads its README and metadata, detects brand colors, stages logos and screenshots |
| Good for | Promos, explainers, announcements | Product launch videos, including from remote agents with no local clone |

## Quick start

### Docker

The image includes Node 22, FFmpeg, a pinned headless Chromium, fonts, HyperFrames, both skills, Remotion, and Python with OpenCV.

```bash
cp .env.example .env
# In .env, set MCP_AUTH_TOKEN (e.g. the output of: openssl rand -hex 32)
docker compose up -d --build
docker compose ps   # wait for "healthy"
```

The server is then at `http://127.0.0.1:3333/mcp`, for this machine only. Set `MEMORY_LIMIT` and `CPU_LIMIT` in `.env` to cap what it may use. [Deployment](docs/deployment.md) covers requirements, remote access, Docker networks and a key per agent.

### Node.js

Requires Node 22.19+, Git, FFmpeg and Chrome or Chromium.

```bash
npm install
npm run build
node scripts/vendor-skills.mjs data/bundled-skills   # download the two skills once

BUNDLED_SKILLS_DIR=data/bundled-skills npm run start:stdio
```

For HTTP, set `MCP_AUTH_TOKEN` as well and use `npm run start:http`. The server does not start over HTTP without a key.

## Connect a client

**Local (stdio)**

```json
{
  "mcpServers": {
    "video-skills": {
      "command": "node",
      "args": ["/path/to/video-skills-mcp/dist/index.js", "--transport", "stdio"],
      "env": {
        "VIDEO_SKILLS_DATA_DIR": "/path/to/video-skills-mcp/data",
        "BUNDLED_SKILLS_DIR": "/path/to/video-skills-mcp/data/bundled-skills"
      }
    }
  }
}
```

**Remote (Streamable HTTP)**

- URL: `http://127.0.0.1:3333/mcp`, or your own HTTPS address
- Header: `Authorization: Bearer <key>`

**Agents that receive files in a chat**

An MCP client usually cannot send file contents. The small [bridge](docs/deployment.md#file-bridge) runs next to the agent, uploads the videos and images a person sent, and saves the result where the agent can attach it.

Then ask for what you need:

> Trim this clip to the first 20 seconds, make it vertical and keep it under 16 MB.

> Make a 15 second launch video for my café app. Here are the logo and two screenshots.

> Create a launch video for `owner/repo`.

## Skill catalog

| Preset ID | Source | Engine | Licence | Status |
| --- | --- | --- | --- | --- |
| `motionboard` | [krisyangdev/motionboard](https://github.com/krisyangdev/motionboard) | HyperFrames | MIT | Built in, tested |
| `hyperframes` | [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | HyperFrames | Apache-2.0 | Built in, tested |
| `hyperframes-video-shotcraft` | [louiseliu/hyperFrames-video-shotcraft](https://github.com/louiseliu/hyperFrames-video-shotcraft) | HyperFrames | Apache-2.0 | Tested |
| `brand-motion-design` | [ouerf-man/brand-motion-design-skill](https://github.com/ouerf-man/brand-motion-design-skill) | HyperFrames | MIT | Tested |
| `video-shotcraft` | [SunCl8/video-shotcraft-skill](https://github.com/SunCl8/video-shotcraft-skill) | Remotion | Apache-2.0 | Tested |
| `mascot-launch-video` | [vedantlavale/mascot-launch-video](https://github.com/vedantlavale/mascot-launch-video) | Custom | None stated | Tested |
| `remotion` | [remotion-dev/skills](https://github.com/remotion-dev/skills) | Remotion | Remotion License | Tested |
| `openmontage` | [OpenMontageInc/OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | OpenMontage | AGPL-3.0 | Tested |
| `make-awesome-video` | [NewTurn2017/make-awesome-video](https://github.com/NewTurn2017/make-awesome-video) | HyperFrames | MIT | Installs |
| `website-to-video` | [OpenMontageInc/OpenMontage](https://github.com/OpenMontageInc/OpenMontage/tree/main/.agents/skills/website-to-video) | HyperFrames | AGPL-3.0 | Installs |
| `motion-tools-and-skills` | [VisualxIntelligence/motion-tools-and-skills](https://github.com/VisualxIntelligence/motion-tools-and-skills) | Mixed | MIT | Installs |
| `awesome-agent-video-skills` | [clonn/awesome-agent-video-skills](https://github.com/clonn/awesome-agent-video-skills) | List of links | MIT | Installs |

"Tested" means a video was rendered with that skill in the Docker image. [Skill requirements](docs/deployment.md#skill-requirements) lists what each one needs.

Installing more skills is off by default, because a skill is third-party instructions and code. `ALLOW_SKILL_INSTALL=true` lets clients install them, and `PREINSTALL_SKILLS` installs the ones you choose at startup. Most also need [`ALLOW_UNSAFE_TOOLS`](docs/configuration.md#security) to run their scripts.

Two licences to check before you use them:

- **Remotion** is free for individuals and small teams. For-profit organisations with more than 3 employees need a [paid licence](https://remotion.dev/license).
- **`mascot-launch-video`** has no licence, so ask its author before reusing its files. It also suggests a paid image service through a referral link; you can use your own artwork instead.

Motionboard's music is CC BY 4.0, so a video that uses it needs a credit. The details are in the skill's `film/music/CREDITS.md`.

## Good to know

- Motionboard recipes are designed for 1920x1080. Another shape needs its layout rebuilt, not only resized.
- Rendering runs on the CPU. The 12 Motionboard recipes that use WebGL can take many minutes and several GB of memory; choose one of the others.
- A 14 second 1080p launch video took about 30 seconds and 530 MB at its peak, in a container with 2 CPUs. [More measurements](docs/deployment.md#measured-use).

## Documentation

- [Tools, resources and prompts](docs/tools.md)
- [Deployment](docs/deployment.md)
- [Configuration, tuning and security](docs/configuration.md)
- [Architecture](docs/architecture.md)

## Development

```bash
npm run dev         # run from source
npm run typecheck
npm test            # render tests need FFmpeg and Chrome, and are skipped without them
```

Built with TypeScript, the MCP SDK, Express, Zod and Vitest.

## About me

I'm **Chirag Patil**, an Agentic AI Engineer. I build the agents, APIs, and apps around them.

GitHub: [@Chirag363](https://github.com/Chirag363)
