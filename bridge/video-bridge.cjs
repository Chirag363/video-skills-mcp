// Stdio MCP server that runs next to an agent (no dependencies, Node 18+). The video service cannot see the agent's files,
// and an agent cannot send bytes to an MCP server, so this moves them:
//   video_upload_file    a file the person sent -> the workspace on the service
//   video_download       a finished render -> a file in the agent's folder, ready to be attached to a reply
// Every other tool is passed through to the service, which does the work and checks the key.
// It reads only media and caption files under VIDEO_READ_ROOTS and writes only to <workspace>/video-output/ under VIDEO_WRITE_ROOTS.
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");

const BASE = (process.env.VIDEO_BASE_URL || "").replace(/\/$/, "");
const KEY_FILE = process.env.VIDEO_KEY_FILE || path.join(__dirname, "video.key");
const MAX_BYTES = Number(process.env.VIDEO_MAX_UPLOAD_MB || 2048) * 1048576;
const KEEP_MS = Number(process.env.VIDEO_OUTPUT_KEEP_HOURS || 24) * 3600_000;
const roots = (value) => (value || "").split(path.delimiter).filter(Boolean);
const READ_ROOTS = roots(process.env.VIDEO_READ_ROOTS); // e.g. /data/attachments:/data/workspaces
const WRITE_ROOTS = roots(process.env.VIDEO_WRITE_ROOTS); // each holds one folder per bot, e.g. /data/workspaces
const EXTENSIONS = new Set(
  ".png .jpg .jpeg .webp .gif .avif .svg .mp4 .m4v .webm .mov .mkv .avi .mp3 .wav .m4a .aac .flac .ogg .srt .vtt .ass .woff2 .woff .ttf .otf".split(" ")
);
let lastFolder = null;

const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const under = (file, list) => {
  for (const root of list.map(real)) if (root && file.startsWith(root + path.sep)) return { root, rel: file.slice(root.length + 1) };
  return null;
};

function readable(requested) {
  const file = real(String(requested || ""));
  if (!file) throw new Error("No file at that path.");
  const place = under(file, READ_ROOTS);
  if (!place) throw new Error("That file is outside the folders this bridge may read.");
  if (place.rel.split(path.sep).some((part) => part.startsWith("."))) throw new Error("Hidden files are never uploaded.");
  if (!EXTENSIONS.has(path.extname(file).toLowerCase())) throw new Error("Only image, audio, video, caption and font files can be uploaded.");
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error("That path is not a file.");
  if (stat.size > MAX_BYTES) throw new Error(`The file is larger than ${MAX_BYTES / 1048576} MB.`);
  return { file, size: stat.size };
}

/** The bot folder a path belongs to: the first folder below a write root. */
function botFolder(file) {
  const place = file && under(file, WRITE_ROOTS);
  return place ? path.join(place.root, place.rel.split(path.sep)[0]) : null;
}

function outputFolder(requested) {
  let folder = lastFolder;
  if (requested) {
    folder = botFolder(real(String(requested)));
    if (!folder) throw new Error("folder must be one of this bot's working folders.");
  }
  if (!folder) throw new Error("Pass folder: your working folder.");
  const out = path.join(folder, "video-output");
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  if (botFolder(real(out)) !== folder) throw new Error("video-output must be a normal folder.");
  for (const name of fs.readdirSync(out)) {
    const old = path.join(out, name);
    try { if (Date.now() - fs.lstatSync(old).mtimeMs > KEEP_MS) fs.rmSync(old); } catch {}
  }
  return out;
}

/** Uses its own connection, so an egress proxy set for the agent does not swallow calls on the private network. */
function request(method, route, { headers = {}, body, stream, timeoutMs = 600_000 } = {}) {
  const url = new URL(BASE + route);
  const mod = url.protocol === "https:" ? https : http;
  const key = fs.readFileSync(KEY_FILE, "utf8").trim();
  return new Promise((resolve, reject) => {
    const req = mod.request(url, {
      method, agent: new mod.Agent(), timeout: timeoutMs,
      headers: { authorization: "Bearer " + key, ...(body ? { "content-length": Buffer.byteLength(body) } : {}), ...headers },
    }, resolve);
    req.on("timeout", () => req.destroy(new Error("The video service did not answer in time.")));
    req.on("error", reject);
    if (stream) pipeline(stream, req).catch(reject);
    else req.end(body);
  });
}

async function text(res) {
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function failure(res) {
  const body = await text(res);
  try { const j = JSON.parse(body); return new Error(j.message || j.error.message); } catch {}
  return new Error(`The video service answered ${res.statusCode}.`);
}

async function upload({ workspaceId, path: source, name, role }) {
  const { file, size } = readable(source);
  lastFolder = botFolder(file) || lastFolder;
  const target = `/v1/workspaces/${encodeURIComponent(workspaceId)}/files/${encodeURIComponent(name || path.basename(file))}`;
  const res = await request("PUT", target, {
    stream: fs.createReadStream(file),
    headers: { "content-length": size, "content-type": "application/octet-stream", "x-asset-role": role || "asset" },
  });
  if (res.statusCode !== 201) throw await failure(res);
  return JSON.parse(await text(res));
}

async function save(route, target) {
  const res = await request("GET", route);
  if (res.statusCode !== 200) throw await failure(res);
  const part = target + ".part";
  try {
    await pipeline(res, fs.createWriteStream(part, { mode: 0o600 }));
    fs.renameSync(part, target);
  } finally {
    fs.rmSync(part, { force: true });
  }
}

async function download({ jobId, folder, frames }) {
  if (!/^render-[0-9a-f]+$/.test(String(jobId))) throw new Error("jobId looks like render- followed by letters and digits.");
  const out = outputFolder(folder);
  const reply = await remote("tools/call", { name: "get_render_job", arguments: { jobId } });
  if (reply.isError) throw new Error(reply.content[0].text);
  const job = JSON.parse(reply.content[0].text);
  if (job.status !== "completed") throw new Error(`The job is ${job.status}. ${job.error || ""}`.trim());
  const name = path.posix.basename(job.downloadPath);
  const file = path.join(out, `${jobId}${path.extname(name)}`);
  await save(`/media/${jobId}/${encodeURIComponent(name)}`, file);
  const done = { path: file, bytes: fs.statSync(file).size, next: "Attach this exact path to your reply to send the file." };
  if (frames) {
    done.frames = [];
    for (const { filename } of job.keyframes) {
      const target = path.join(out, `${jobId}-${path.basename(filename)}`);
      await save(`/media/${jobId}/frames/${encodeURIComponent(filename)}`, target);
      done.frames.push(target);
    }
  }
  return done;
}

/** One JSON-RPC call. The service must run with MCP_STATELESS=true. */
async function remote(method, params) {
  const res = await request("POST", "/mcp", {
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (res.statusCode !== 200) throw await failure(res);
  const reply = JSON.parse(await text(res));
  if (reply.error) throw new Error(reply.error.message);
  return reply.result;
}

const LOCAL = {
  video_upload_file: {
    run: upload,
    description: "Send a file the person attached (video, logo, screenshot, music, captions, font) to a video workspace. Pass its exact path. Use this instead of base64.",
    inputSchema: {
      type: "object", required: ["workspaceId", "path"], additionalProperties: false,
      properties: {
        workspaceId: { type: "string" },
        path: { type: "string", description: "Exact path of the file" },
        name: { type: "string", description: "Optional new file name, e.g. logo.png" },
        role: { type: "string", enum: ["asset", "reference"], description: "'reference' for style inspiration that must not appear in the video" },
      },
    },
  },
  video_download: {
    run: download,
    description: "Save the result of a finished job into your working folder and return its path, ready to attach to your reply.",
    inputSchema: {
      type: "object", required: ["jobId"], additionalProperties: false,
      properties: {
        jobId: { type: "string" },
        folder: { type: "string", description: "Your working folder. Needed if you have not uploaded a file from it." },
        frames: { type: "boolean", description: "Also save the keyframe images" },
      },
    },
  },
};

async function handle(method, params = {}) {
  if (method === "initialize") {
    let instructions;
    try { instructions = (await remote("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "video-bridge", version: "1.0.0" } })).instructions; } catch {}
    return { protocolVersion: params.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "video", version: "1.0.0" }, instructions };
  }
  if (method === "ping") return {};
  if (method === "tools/list") {
    let tools = [];
    try { tools = (await remote("tools/list", {})).tools; } catch (e) { process.stderr.write(`video-bridge: ${e.message}\n`); }
    return { tools: [...tools, ...Object.entries(LOCAL).map(([name, { run, ...tool }]) => ({ name, ...tool }))] };
  }
  if (method === "tools/call") {
    const local = LOCAL[params.name];
    try {
      if (!local) return await remote("tools/call", params);
      return { content: [{ type: "text", text: JSON.stringify(await local.run(params.arguments || {}), null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: `Error: ${e.message}` }] };
    }
  }
  return undefined;
}

require("node:readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined || !message.method) return;
  const result = await handle(message.method, message.params);
  const reply = result ? { result } : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...reply }) + "\n");
});
