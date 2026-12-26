# Deployment

How to run the server for yourself or for several agents.

## Start it

```bash
cp .env.example .env      # set MCP_AUTH_TOKEN, or MCP_KEYS_FILE as below
docker compose up -d --build
docker compose ps         # wait for "healthy"
```

The server listens on `127.0.0.1:3333`. The container runs as a normal user with a read-only root file system and no added capabilities, and writes only to the `/data` volume. It refuses to start without a key.

Remotion and Python make the image larger. Leave them out with `WITH_REMOTION=false` or `WITH_PYTHON=false` in `.env` before building.

Without Docker, follow the [Node.js steps](../README.md#nodejs). Over HTTP it listens on `127.0.0.1` unless you set `HOST`.

## Requirements

| | Memory | CPU |
| --- | --- | --- |
| Minimum: 1080p processing and short 1080p renders | 1 GB | 1 core |
| Recommended: everything except WebGL, one job at a time | 2 GB | 2 cores |

Plan 4 GB of disk for the image and up to `MAX_DATA_GB` for each agent's files. No graphics card is needed. More cores mean faster renders.

Set limits in `.env`:

```bash
MEMORY_LIMIT=2g
CPU_LIMIT=2
```

The server sees these limits. A job waits until enough memory is free, and one that can never fit is refused with a message that says how much it needs. To run jobs side by side, raise `MAX_CONCURRENT_RENDERS` and allow about 600 MB for each. [Memory and CPU](configuration.md#memory-and-cpu) lists every setting.

## Remote access

Put a reverse proxy with HTTPS in front of `127.0.0.1:3333`, and set `PUBLIC_BASE_URL` to its address to get download links. `BIND_ADDRESS` publishes the port on another interface; do that only on a private network, because the traffic is not encrypted.

## Connect agents over a Docker network

Attach the server to a network the agent is already on, with a `docker-compose.override.yml` next to `docker-compose.yml`:

```yaml
services:
  video-skills-mcp:
    networks: [agent-network]
networks:
  agent-network:
    external: true
    name: <name of the existing network>
```

Agents then use `http://video-skills-mcp:3333/mcp`. List several networks to serve several isolated agents.

## One key per agent

With a keys file, each agent sees only its own workspaces and videos. Skills and the render queue are shared.

```bash
mkdir -p keys
openssl rand -hex 32 | tr -d '\n' > keys/agent-01.key                       # goes to the agent
echo "agent-01 $(sha256sum < keys/agent-01.key | cut -d' ' -f1)" >> keys/agents   # stays with the server
```

Mount only the `agents` file, and leave `MCP_AUTH_TOKEN` unset:

```yaml
services:
  video-skills-mcp:
    environment:
      MCP_KEYS_FILE: /keys/agents
    volumes:
      - ./keys/agents:/keys/agents:ro
```

User ID 1000 must be able to read the file. Agent names use lowercase letters, digits and hyphens. After adding or removing a key, restart the container. If you mount the folder instead of the file, changes are picked up without a restart.

## File bridge

An MCP client usually cannot send file contents to a server. `bridge/video-bridge.cjs` runs next to the agent as a stdio MCP server and passes every tool through. It also adds two of its own:

| Tool | Purpose |
| --- | --- |
| `video_upload_file` | Upload a file the person sent, such as a video or a logo, to a workspace |
| `video_download` | Save the result of a job, and optionally its keyframes, in the agent's folder |

It needs Node 18+ and no packages. Copy the file to the agent and register it:

```json
{
  "mcpServers": {
    "video": {
      "command": "node",
      "args": ["/path/to/video-bridge.cjs"],
      "env": {
        "VIDEO_BASE_URL": "http://video-skills-mcp:3333",
        "VIDEO_KEY_FILE": "/path/to/agent-01.key",
        "VIDEO_READ_ROOTS": "/data/attachments:/data/workspaces",
        "VIDEO_WRITE_ROOTS": "/data/workspaces"
      }
    }
  }
}
```

| Variable | Default | Description |
| --- | --- | --- |
| `VIDEO_BASE_URL` | Required | Address of the server, without `/mcp` |
| `VIDEO_KEY_FILE` | `video.key` next to the bridge | File holding the agent's key |
| `VIDEO_READ_ROOTS` | None | Folders it may upload from, separated by `:` |
| `VIDEO_WRITE_ROOTS` | None | Folders that each hold one folder per bot. Videos go to `<bot folder>/video-output/`. |
| `VIDEO_MAX_UPLOAD_MB` | `2048` | Largest upload |
| `VIDEO_OUTPUT_KEEP_HOURS` | `24` | Old files in `video-output/` are deleted at the next download |

It uploads only image, audio, video, caption and font files, and never hidden ones. The server must run with `MCP_STATELESS=true`, which is the default in `docker-compose.yml`.

## Outbound access

Video processing, and rendering with the built-in skills, work with no internet access at all. These domains add the rest:

| Domain | Needed for | Without it |
| --- | --- | --- |
| `github.com` | Launch videos from a repository, and installing skills | Those cannot be used |
| `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org` | `npm install` and `pip install` in a workspace | See the skills below |
| `fonts.googleapis.com`, `fonts.gstatic.com` | Fonts that are not in the image | A similar font is used and the job log has a warning |
| Your S3 or R2 endpoint | Uploading finished videos | Leave storage unset |
| Hosts of asset URLs | `stage_asset` with a URL | Upload the file instead |

Behind a proxy, set `HTTP_PROXY`, `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1`.

Building the image also needs `deb.debian.org`, `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`, `cdn.playwright.dev`, `github.com` and Google Fonts.

## Skill requirements

The Docker image has what these skills need, apart from the downloads listed here. Those marked "shell" need `ALLOW_UNSAFE_TOOLS=true`.

| Preset | Shell | Downloads when used |
| --- | --- | --- |
| `motionboard`, `hyperframes` | No | None |
| `hyperframes-video-shotcraft` | No | None. Its template has placeholder images, so supply your own. |
| `make-awesome-video` | For its analysis scripts | Reference videos you choose |
| `brand-motion-design` | Yes | npm packages |
| `video-shotcraft` | Yes | npm packages |
| `mascot-launch-video` | Yes | Google Fonts. Its optional paid image service is `monid.ai`. |
| `remotion` | Yes | None for the common packages, npm for others |
| `openmontage` | Yes | npm and Python packages, and any paid services you connect |
| `website-to-video` | Yes | The website itself |
| `motion-tools-and-skills` | Depends on the skill | Depends on the skill |

## Measured use

Measured in the Docker image with 2 CPUs and no graphics card, on arm64. Memory is the peak for the whole container, without file cache that Linux can take back.

### Rendering, 1080p at 30 fps

| Task | Time | Peak memory | Before optimization |
| --- | --- | --- | --- |
| Idle server | | 45 MB | 132 MB |
| HTML + Playwright, 14 s | 17 s | 491 MB | 830 MB |
| HTML + Playwright, 45 s | 41 s | 563 MB | 1275 MB |
| HyperFrames, 14 s | 28 s | 553 MB | 693 MB |
| HyperFrames, 45 s | 80 s | 561 MB | 881 MB |
| Remotion, 14 s | 30 s | 661 MB | About 1500 MB |
| Remotion, 45 s | 94 s | 607 MB | Not measured |

The picture is practically the same as before (SSIM 0.999). The 14 s HyperFrames video also renders with `MEMORY_LIMIT=700m`, at the same speed.

Skills that bring their own scripts, encoder settings or packages can need more: 790 MB for `mascot-launch-video`, 1.6 GB for `openmontage` and 1.7 GB for `video-shotcraft`.

### Processing

A 30 s 1080p clip with sound:

| Task | Time | Peak memory |
| --- | --- | --- |
| Trim on a keyframe, convert to MKV, join matching clips, change audio, extract audio | Under 1 s | 75 to 100 MB |
| Extract 15 stills | 1 s | 114 MB |
| Trim 10 s at any point | 13 s | 271 MB |
| Compress | 36 s | 282 MB |
| Compress to 8 MB at 720p | 29 s | 180 MB |
| Resize to 9:16 | 22 s | 160 MB |
| Burn in captions | 34 s | 294 MB |
| Convert to GIF | 13 s | 135 MB |
| Convert to WebM | 120 s | 326 MB |

Longer videos take longer but not more memory: resizing a 2 minute clip peaked at 173 MB. Re-encoding 4K HDR video from a phone needs about 1.3 GB, or about 600 MB when it is made smaller at the same time.

## Storage and cleanup

Over HTTP, workspaces and videos are deleted a week after their last use. When an agent's files pass 10 GB, the oldest are deleted first. Change this with `RETENTION_HOURS` and `MAX_DATA_GB`. The size limit is per agent, so plan disk space for all of them.

Download a video you want to keep, or configure cloud storage.
