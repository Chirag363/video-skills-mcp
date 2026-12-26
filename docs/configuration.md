# Configuration

Settings come from environment variables. Three have command-line overrides: `--transport`, `--port` and `--data-dir`.

Docker Compose reads `.env` but only forwards the variables listed in `docker-compose.yml`. Add others there if you need them.

## Server

| Variable | Default | Description |
| --- | --- | --- |
| `MCP_TRANSPORT` | `http` | `http` or `stdio` |
| `HOST` | `0.0.0.0` | Bind address. Use `127.0.0.1` for local-only access. |
| `PORT` | `3333` | HTTP port |
| `PUBLIC_BASE_URL` | `http://localhost:<port>` | Base for download and preview links |
| `MCP_AUTH_TOKEN` | Unset | Bearer token required on `/mcp` |
| `MCP_STATELESS` | `false` | Handle each request without a session |
| `VIDEO_SKILLS_DATA_DIR` | `./data` | Skills, workspaces and renders |
| `GITHUB_TOKEN` | Unset | Access to private repositories |

## Executables

| Variable | Default |
| --- | --- |
| `FFMPEG_BIN` | `ffmpeg` |
| `FFPROBE_BIN` | `ffprobe` |
| `CHROMIUM_BIN` | Detected from common Linux paths |

On macOS and Windows, set `CHROMIUM_BIN` or let Playwright use its own browser.

## Limits and tuning

| Variable | Default | Description |
| --- | --- | --- |
| `MAX_ASSET_DOWNLOAD_MB` | `50` | Largest asset downloaded from a URL |
| `COMMAND_TIMEOUT_MS` | `300000` | Workspace commands, clones and skill installs |
| `RENDER_TIMEOUT_MS` | `600000` | A single render |
| `MAX_CONCURRENT_RENDERS` | `1` | Renders running at once; the rest are queued |
| `REMOTION_CONCURRENCY` | `1` | Remotion browser tabs per render |
| `FFMPEG_THREADS` | `2` | FFmpeg threads |
| `CHROMIUM_RENDERER_MAX_HEAP_MB` | `512` | Browser heap for `html-playwright` (minimum 128) |
| `MCP_SESSION_IDLE_TTL_MS` | `1800000` | Close idle HTTP sessions after this long |
| `MCP_MAX_SESSIONS` | `50` | Session limit; the least recently used is closed first |
| `CHILD_NODE_OPTIONS` | Unset | `NODE_OPTIONS` for render and command processes |

The defaults favor low memory use. On a larger machine, raise `REMOTION_CONCURRENCY` and `FFMPEG_THREADS` first for faster renders, then `MAX_CONCURRENT_RENDERS` for more throughput.

## Cloud storage

Set `S3_BUCKET` to upload finished videos to S3, Cloudflare R2 or another compatible service.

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
| `POST`, `GET`, `DELETE /mcp` | Bearer token, when configured |
| `GET /health` | Public: runtimes, counts, queue and memory |
| `GET /media/:jobId/video.mp4` | Job token or bearer token; supports range requests |
| `GET /media/:jobId/frames/:filename` | Job token or bearer token |
| `GET /preview/:jobId` | Job token or bearer token |

Download and preview links already include the job token, so anyone with a link can view that video. With stdio there is no HTTP server, so use the job's `outputPath` instead.

## Security

Treat access to this server as shell access to its host or container.

- **Set `MCP_AUTH_TOKEN`** whenever the port is reachable by others, and serve it over HTTPS behind a reverse proxy.
- **Commands are not sandboxed.** File tools are confined to the workspace, but `run_workspace_command` and custom renders run with the server's permissions. Known secrets are removed from their environment. Prefer Docker for isolation.
- **Use a narrow GitHub token.** Choose a fine-grained, read-only token limited to the repositories you need. A cloned workspace keeps the token in `repo/.git/config`, where workspace tools can read it. Delete private workspaces when finished.
- **Asset URLs are fetched by the server**, which can reach its own network. Restrict outbound access where that matters.
- **Skills are third-party code and instructions.** Review them before installing.
