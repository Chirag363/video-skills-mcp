# Configuration

Settings come from environment variables. HTTP needs `MCP_AUTH_TOKEN` or `MCP_KEYS_FILE`, and the server does not start without one. Three have command-line overrides: `--transport`, `--port` and `--data-dir`.

Docker Compose reads `.env` and forwards the variables listed in `docker-compose.yml`. Add others there if you need them.

## Server

| Variable | Default | Description |
| --- | --- | --- |
| `MCP_TRANSPORT` | `http` | `http` or `stdio` |
| `HOST` | `127.0.0.1` | Bind address. The Docker image uses `0.0.0.0` inside its own network. |
| `PORT` | `3333` | HTTP port |
| `MCP_AUTH_TOKEN` | Unset | One bearer key, at least 16 characters |
| `MCP_KEYS_FILE` | Unset | One key per agent. See [Deployment](deployment.md#one-key-per-agent). |
| `PUBLIC_BASE_URL` | Unset | Address people can open. Without it, no download or preview links are returned. |
| `MCP_STATELESS` | `false` | Handle each request without a session. The file bridge needs `true`, the default in `docker-compose.yml`. |
| `VIDEO_SKILLS_DATA_DIR` | `./data` | Skills, workspaces and renders |
| `BUNDLED_SKILLS_DIR` | Unset | Folder with built-in skills. Set in the Docker image. |
| `ALLOW_UNSAFE_TOOLS` | `false` | Shell commands, and the engines `remotion`, `openmontage`, `custom` and `ffmpeg` |
| `ALLOW_SKILL_INSTALL` | Same as `ALLOW_UNSAFE_TOOLS` | Let clients install and remove skills |
| `PREINSTALL_SKILLS` | Unset | Preset IDs to install at startup, separated by commas. Works without the two settings above. |
| `REMOTION_DIR` | Unset | Folder with ready-made Remotion packages. Set in the Docker image. |
| `RESTRICT_PAGE_NETWORK` | `true` | Keep HyperFrames pages away from private addresses |
| `GITHUB_TOKEN` | Unset | Access to private repositories |

## Executables

| Variable | Default |
| --- | --- |
| `FFMPEG_BIN` | `ffmpeg` |
| `FFPROBE_BIN` | `ffprobe` |
| `CHROMIUM_BIN` | Detected from common Linux paths and Google Chrome on macOS |

## Memory and CPU

The defaults use as little memory as possible. Raise them if you have room to spare.

| Variable | Default | Description |
| --- | --- | --- |
| `MEMORY_LIMIT` | `0` (none) | Docker only: memory for the whole container, such as `2g` |
| `CPU_LIMIT` | `0` (none) | Docker only: number of CPUs, such as `2` or `1.5` |
| `MEMORY_CHECK` | `true` | Wait for enough free memory before starting a job, on Linux. A job that could never fit is refused with a clear message. |
| `MAX_CONCURRENT_RENDERS` | `1` | Jobs running at once, across all agents; the rest are queued |
| `FFMPEG_THREADS` | `2` | More is faster and uses more memory |
| `RENDER_SEGMENT_FRAMES` | `300` | Restart the browser after this many frames, so long videos need no more memory than short ones |
| `REMOTION_CONCURRENCY` | `1` | Remotion browser tabs per render |
| `CHROMIUM_RENDERER_MAX_HEAP_MB` | `512` | Browser heap for `html-playwright` (minimum 128) |

`MEMORY_LIMIT` and `CPU_LIMIT` are read by `docker-compose.yml`. Without Docker, use your service manager, for example `MemoryMax=` and `CPUQuota=` in systemd. [Requirements](deployment.md#requirements) has measured numbers.

`MAX_CONCURRENT_RENDERS` does not cover `run_workspace_command`, which runs at once.

## Limits

| Variable | Default | Description |
| --- | --- | --- |
| `MAX_UPLOAD_MB` | `2048` | Largest upload, and largest file to process |
| `MAX_ASSET_DOWNLOAD_MB` | `500` | Largest file fetched from a URL |
| `MAX_VIDEO_MINUTES` | `120` | Longest video to process |
| `MAX_VIDEO_MEGAPIXELS` | `9` | Largest frame to process; `9` allows 4K |
| `COMMAND_TIMEOUT_MS` | `300000` | Workspace commands, clones and skill installs |
| `RENDER_TIMEOUT_MS` | `600000` | A single render or processing step. Raise it for long videos. |
| `RETENTION_HOURS` | `168` for HTTP, `0` for stdio | Delete workspaces and renders this long after their last use; `0` keeps them |
| `MAX_DATA_GB` | `10` | Storage per agent |
| `MCP_SESSION_IDLE_TTL_MS` | `1800000` | Close idle HTTP sessions after this long |
| `MCP_MAX_SESSIONS` | `50` | Session limit; the least recently used is closed first |
| `CHILD_NODE_OPTIONS` | Unset | `NODE_OPTIONS` for render and command processes |

## Proxy

Set `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` as usual, plus `NODE_USE_ENV_PROXY=1`. [Deployment](deployment.md#outbound-access) lists the domains to allow.

## Cloud storage

Set `S3_BUCKET` to upload every result to S3, Cloudflare R2 or another compatible service.

| Variable | Default | Description |
| --- | --- | --- |
| `S3_BUCKET` | Unset | Enables uploads |
| `S3_REGION` | `auto` | Set a real region for AWS |
| `S3_ENDPOINT` | Unset | Custom endpoint, needed for R2 |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Unset | Falls back to the AWS credential chain |
| `S3_PUBLIC_BASE_URL` | Unset | Return public links instead of signed ones |
| `S3_SIGNED_URL_TTL_SECONDS` | `86400` | Signed link lifetime |
| `S3_FORCE_PATH_STYLE` | On with a custom endpoint | Path-style addressing |

## HTTP endpoints

| Endpoint | Access |
| --- | --- |
| `POST`, `GET`, `DELETE /mcp` | Bearer key |
| `PUT /v1/workspaces/:id/files/:name` | Bearer key; raw file upload |
| `GET /health` | Public: runtimes, counts, queue and memory |
| `GET /media/:jobId/:file` | The result of a job, at its `downloadPath`. Job token or the owner's key; supports range requests |
| `GET /media/:jobId/frames/:filename` | Job token or the owner's key |
| `GET /preview/:jobId` | Job token or the owner's key |

Download and preview links already include the job token, so anyone with a link can view that video. With stdio there is no HTTP server, so use the job's `outputPath` instead.

## Security

What the server does by default:

- **Keys.** HTTP always needs a key. With a keys file, each agent has separate workspaces, renders and sessions.
- **No shell.** Command tools, skill installs and command-based engines are off until you turn them on. The model can write HTML, CSS and JavaScript, which run in a headless browser.
- **Files.** Tools and renders are limited to the workspace. Links that lead outside it are refused.
- **Video processing.** The tools take fixed options only. FFmpeg may open local files only, and playlists are refused because they can point at other files.
- **Network.** Repositories come from GitHub only. Asset URLs and pages can reach public addresses only.
- **Secrets.** Server secrets are not passed to renders. A GitHub token is used for the clone and is not saved.
- **Limits.** Jobs have a time limit, and stopping one also stops its browser. Storage is capped and old files are deleted.

What to take care of:

- **`ALLOW_UNSAFE_TOOLS=true` gives clients a shell** with the server's permissions, including its secrets. Use it only for a single trusted client. It cannot be combined with `MCP_KEYS_FILE`.
- **Installing a skill copies files and runs nothing**, but its text becomes instructions for your model. Install skills you trust.
- **Chromium runs without its own sandbox**, because the container blocks what it needs. Keep the restrictions in `docker-compose.yml`, which contain the browser instead.
- **Use HTTPS** through a reverse proxy if traffic leaves a private network.
- **Use a narrow GitHub token**: fine-grained, read-only and limited to the repositories you need. Every agent can clone what it can read.
- **Links contain a token.** With `PUBLIC_BASE_URL` set, anyone who has a link can view that video.
