# video-skills-mcp

An MCP server that lets an AI model make real videos. It installs agent video skills on demand, gives the model an isolated workspace to write the composition in, renders it to MP4, and returns keyframes so the model can check its own work.

The model you are already chatting with does the creative work, so the server needs no LLM API key of its own.

- **24 tools, 6 resources and 2 guided prompts** over stdio or Streamable HTTP
- **12 catalog presets**, plus any GitHub repo or local folder containing a `SKILL.md`
- **Several render engines**: HyperFrames, Remotion, HTML + Playwright, FFmpeg, OpenMontage, or a custom command
- **Visual QA** through keyframes returned as MCP image blocks
- **Delivery** as a local file, a download link, a preview page, or an S3 / Cloudflare R2 upload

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

There are two ways to start a video:

| | From a conversation | From a GitHub repo |
| --- | --- | --- |
| Tool | `create_asset_workspace` | `create_repo_workspace` |
| Input | Brief, script, brand kit, images, audio, SVGs | `owner/repo` or a repo URL |
| Server does | Stages your assets | Clones the repo, reads its README and metadata, detects brand colors, stages logos and screenshots |
| Good for | Promos, explainers, announcements | Product launch videos, including from remote agents with no local clone |

## Quick start

### Docker

The image includes Node 22, FFmpeg, Chromium, fonts, Playwright and the Remotion CLI.

```bash
cp .env.example .env
# In .env, set MCP_AUTH_TOKEN (e.g. the output of: openssl rand -hex 32)
# and PUBLIC_BASE_URL if the server is not on localhost
docker compose up -d --build
curl http://localhost:3333/health
```

### Node.js

Requires Node 22+ and Git. Rendering also needs FFmpeg, and the `html-playwright` engine needs Playwright with Chromium.

```bash
npm install
npm run build

npm run start:stdio   # local clients
npm run start:http    # http://localhost:3333/mcp
```

The server does not load `.env` by itself outside Docker. To use one:

```bash
node --env-file=.env dist/index.js
```

> [!WARNING]
> Clients can run shell commands on the server, and HTTP authentication is off until `MCP_AUTH_TOKEN` is set. Always set it before exposing the port. See [Security](docs/configuration.md#security).

## Connect a client

**Local (stdio)**

```json
{
  "mcpServers": {
    "video-skills": {
      "command": "node",
      "args": ["/path/to/video-skills-mcp/dist/index.js", "--transport", "stdio"],
      "env": {
        "VIDEO_SKILLS_DATA_DIR": "/path/to/video-skills-mcp/data"
      }
    }
  }
}
```

**Remote (Streamable HTTP)**

- URL: `https://<your-domain>/mcp`
- Header: `Authorization: Bearer <MCP_AUTH_TOKEN>`

Then ask for a video:

> Make a 15 second vertical promo for my coffee app using the motionboard skill.

> Create a launch video for `owner/repo`.

## Skill catalog

Install any of these with `install_skill` and the preset ID.

| Preset ID | Source | Engine |
| --- | --- | --- |
| `mascot-launch-video` | [vedantlavale/mascot-launch-video](https://github.com/vedantlavale/mascot-launch-video) | Remotion |
| `motionboard` | [krisyangdev/motionboard](https://github.com/krisyangdev/motionboard) | HyperFrames |
| `hyperframes-video-shotcraft` | [louiseliu/hyperFrames-video-shotcraft](https://github.com/louiseliu/hyperFrames-video-shotcraft) | HyperFrames |
| `make-awesome-video` | [NewTurn2017/make-awesome-video](https://github.com/NewTurn2017/make-awesome-video) | HTML + Playwright |
| `hyperframes` | [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | HyperFrames |
| `brand-motion-design` | [ouerf-man/brand-motion-design-skill](https://github.com/ouerf-man/brand-motion-design-skill) | HTML + Playwright |
| `video-shotcraft` | [SunCl8/video-shotcraft-skill](https://github.com/SunCl8/video-shotcraft-skill) | HTML + Playwright |
| `motion-tools-and-skills` | [VisualxIntelligence/motion-tools-and-skills](https://github.com/VisualxIntelligence/motion-tools-and-skills) | HTML + Playwright |
| `remotion` | [remotion-dev/skills](https://github.com/remotion-dev/skills) | Remotion |
| `openmontage` | [OpenMontageInc/OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | OpenMontage |
| `website-to-video` | [OpenMontageInc/OpenMontage](https://github.com/OpenMontageInc/OpenMontage) | OpenMontage |
| `awesome-agent-video-skills` | [clonn/awesome-agent-video-skills](https://github.com/clonn/awesome-agent-video-skills) | Directory for discovery |

These are third-party projects with their own licenses. Review a skill before installing it.

## Documentation

- [Tools, resources and prompts](docs/tools.md)
- [Configuration, tuning and security](docs/configuration.md)
- [Architecture](docs/architecture.md)

## Development

```bash
npm run dev         # run from source
npm run typecheck
npm test            # some tests need git and ffmpeg
```

Built with TypeScript, the MCP SDK, Express, Zod and Vitest.

## About me

I'm **Chirag Patil**, an Agentic AI Engineer. I build the agents, APIs, and apps around them.

GitHub: [@Chirag363](https://github.com/Chirag363)
