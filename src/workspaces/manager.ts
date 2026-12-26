import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { ServerConfig } from "../config.js";
import { cloneRepo, resolveCloneUrl } from "../git.js";
import { fetchPublic } from "../net.js";
import { SkillRegistry } from "../skills/registry.js";
import { StagedAsset, VideoBrief, WorkspaceManifest } from "../types.js";
import { analyzeRepo } from "./repoAnalyzer.js";
import { readHead, resolveIdDir, resolveInsideRoot, sanitizeFilename } from "./safePath.js";

const execFileAsync = promisify(execFile);
const MAX_EDIT_BYTES = 5 * 1024 * 1024;

export interface AssetInput {
  name: string;
  url?: string;
  base64?: string;
  textContent?: string;
  mimeType?: string;
  role?: "asset" | "reference";
  /** A file on this machine. Only for stdio. */
  localPath?: string;
}

export interface CreateAssetWorkspaceOptions {
  brief: VideoBrief;
  assets?: AssetInput[];
  skills?: string[];
  workspaceId?: string;
}

export interface CreateRepoWorkspaceOptions {
  repoUrl: string;
  ref?: string;
  subdir?: string;
  githubToken?: string;
  briefOverrides?: Partial<VideoBrief>;
  extraAssets?: AssetInput[];
  skills?: string[];
  workspaceId?: string;
  copyTopAssetsLimit?: number;
}

function inferMimeAndKind(filename: string, explicitMime?: string): {
  mimeType: string;
  kind: StagedAsset["kind"];
} {
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, { mimeType: string; kind: StagedAsset["kind"] }> = {
    ".png": { mimeType: "image/png", kind: "image" },
    ".jpg": { mimeType: "image/jpeg", kind: "image" },
    ".jpeg": { mimeType: "image/jpeg", kind: "image" },
    ".webp": { mimeType: "image/webp", kind: "image" },
    ".gif": { mimeType: "image/gif", kind: "image" },
    ".svg": { mimeType: "image/svg+xml", kind: "svg" },
    ".mp4": { mimeType: "video/mp4", kind: "video" },
    ".webm": { mimeType: "video/webm", kind: "video" },
    ".mov": { mimeType: "video/quicktime", kind: "video" },
    ".m4v": { mimeType: "video/mp4", kind: "video" },
    ".mkv": { mimeType: "video/x-matroska", kind: "video" },
    ".avi": { mimeType: "video/x-msvideo", kind: "video" },
    ".m4a": { mimeType: "audio/mp4", kind: "audio" },
    ".aac": { mimeType: "audio/aac", kind: "audio" },
    ".flac": { mimeType: "audio/flac", kind: "audio" },
    ".srt": { mimeType: "application/x-subrip", kind: "text" },
    ".vtt": { mimeType: "text/vtt", kind: "text" },
    ".ass": { mimeType: "text/x-ssa", kind: "text" },
    ".mp3": { mimeType: "audio/mpeg", kind: "audio" },
    ".wav": { mimeType: "audio/wav", kind: "audio" },
    ".ogg": { mimeType: "audio/ogg", kind: "audio" },
    ".woff2": { mimeType: "font/woff2", kind: "font" },
    ".woff": { mimeType: "font/woff", kind: "font" },
    ".ttf": { mimeType: "font/ttf", kind: "font" },
    ".json": { mimeType: "application/json", kind: "text" },
    ".md": { mimeType: "text/markdown", kind: "text" },
    ".txt": { mimeType: "text/plain", kind: "text" },
    ".css": { mimeType: "text/css", kind: "text" },
  };
  const found = map[ext];
  if (found) {
    return { mimeType: explicitMime || found.mimeType, kind: found.kind };
  }
  return { mimeType: explicitMime || "application/octet-stream", kind: "other" };
}

/** Bytes used by a folder; 0 when it does not exist. */
export function folderSize(dir: string): number {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      total += fs.lstatSync(path.join(entry.parentPath, entry.name), { throwIfNoEntry: false })?.size ?? 0;
    }
  }
  return total;
}

/** Decodes piece by piece, so the decoded file is never in memory as a whole. */
function* decodeBase64(data: string): Generator<Buffer> {
  const step = 4 * 64 * 1024;
  const clean = data.slice(/^data:[^,]*,/.exec(data.slice(0, 200))?.[0].length ?? 0).replace(/\s+/g, "");
  for (let i = 0; i < clean.length; i += step) yield Buffer.from(clean.slice(i, i + step), "base64");
}

function sanitizeWorkspaceId(id?: string): string {
  if (id) {
    const cleaned = id.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^[-_]+/, "").slice(0, 64);
    if (cleaned.length >= 2) return cleaned;
  }
  return `ws-${crypto.randomBytes(4).toString("hex")}`;
}

export class WorkspaceManager {
  constructor(
    private readonly config: ServerConfig,
    private readonly skillRegistry: SkillRegistry
  ) {
    fs.mkdirSync(config.workspacesDir, { recursive: true });
  }

  private manifestPath(workspaceId: string): string {
    return path.join(resolveIdDir(this.config.workspacesDir, workspaceId), "manifest.json");
  }

  /** Marks a workspace as in use, so cleanup counts from the last change. */
  private touch(workspaceId: string): void {
    const now = new Date();
    fs.utimesSync(this.manifestPath(workspaceId), now, now);
  }

  public lastUsed(workspaceId: string): number {
    return fs.statSync(this.manifestPath(workspaceId)).mtimeMs;
  }

  private freeBytes(): number {
    return this.config.maxDataBytes - folderSize(this.config.workspacesDir) - folderSize(this.config.rendersDir);
  }

  public assertQuota(incomingBytes = 0): void {
    if (incomingBytes > this.freeBytes()) {
      throw new Error(
        `Storage limit reached (${(this.config.maxDataBytes / 1024 ** 3).toFixed(1)} GB). Delete old workspaces with delete_workspace.`
      );
    }
  }

  private saveManifest(manifest: WorkspaceManifest): void {
    manifest.updatedAt = new Date().toISOString();
    fs.writeFileSync(
      this.manifestPath(manifest.id),
      JSON.stringify(manifest, null, 2),
      "utf8"
    );
    fs.writeFileSync(
      path.join(manifest.rootDir, "brief.json"),
      JSON.stringify(manifest.brief, null, 2),
      "utf8"
    );
  }

  public getWorkspace(workspaceId: string): WorkspaceManifest {
    const file = this.manifestPath(workspaceId);
    if (!fs.existsSync(file)) {
      throw new Error(`Workspace "${workspaceId}" not found.`);
    }
    const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as WorkspaceManifest;
    // Agents can write files here, so locations come from the id and never from the file.
    const rootDir = path.dirname(file);
    return {
      ...manifest,
      id: workspaceId,
      rootDir,
      assetsDir: path.join(rootDir, "assets"),
      videoDir: path.join(rootDir, "video"),
      repoDir: manifest.repoDir && path.join(rootDir, "repo"),
    };
  }

  public listWorkspaces(): WorkspaceManifest[] {
    if (!fs.existsSync(this.config.workspacesDir)) return [];
    const results: WorkspaceManifest[] = [];
    for (const entry of fs.readdirSync(this.config.workspacesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9]/.test(entry.name)) continue;
      const mPath = this.manifestPath(entry.name);
      if (fs.existsSync(mPath)) {
        try {
          results.push(this.getWorkspace(entry.name));
        } catch {
          // Skip invalid manifest
        }
      }
    }
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public deleteWorkspace(workspaceId: string): boolean {
    const wsDir = resolveIdDir(this.config.workspacesDir, workspaceId);
    if (!fs.existsSync(wsDir)) return false;
    fs.rmSync(wsDir, { recursive: true, force: true });
    return true;
  }

  /**
   * Case 1: Conversational / repo-less asset-driven workspace creation.
   */
  public async createAssetWorkspace(
    options: CreateAssetWorkspaceOptions
  ): Promise<WorkspaceManifest> {
    const id = sanitizeWorkspaceId(options.workspaceId);
    const rootDir = resolveIdDir(this.config.workspacesDir, id);
    this.assertQuota();
    if (fs.existsSync(rootDir)) {
      throw new Error(`Workspace "${id}" already exists.`);
    }

    const assetsDir = path.join(rootDir, "assets");
    const videoDir = path.join(rootDir, "video");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(videoDir, { recursive: true });

    const now = new Date().toISOString();
    const manifest: WorkspaceManifest = {
      id,
      mode: "assets",
      createdAt: now,
      updatedAt: now,
      rootDir,
      assetsDir,
      videoDir,
      attachedSkills: [],
      brief: {
        aspectRatio: "16:9",
        targetDurationSec: 15,
        ...options.brief,
      },
      assets: [],
    };
    this.saveManifest(manifest);

    if (options.skills?.length) {
      for (const skillName of options.skills) {
        this.attachSkill(id, skillName);
      }
    }

    if (options.assets?.length) {
      for (const asset of options.assets) {
        await this.stageAsset(id, asset);
      }
    }

    return this.getWorkspace(id);
  }

  /**
   * Case 2: Remote-harness GitHub repo hydration workspace (clones repo locally on the MCP server
   * so models connected only via GitHub MCP can run repo-based video skills).
   */
  public async createRepoWorkspace(
    options: CreateRepoWorkspaceOptions
  ): Promise<WorkspaceManifest> {
    const id = sanitizeWorkspaceId(options.workspaceId);
    const rootDir = resolveIdDir(this.config.workspacesDir, id);
    this.assertQuota();
    if (fs.existsSync(rootDir)) {
      throw new Error(`Workspace "${id}" already exists.`);
    }

    const { displayUrl, cloneUrl } = resolveCloneUrl(this.config, options.repoUrl);
    const assetsDir = path.join(rootDir, "assets");
    const videoDir = path.join(rootDir, "video");
    const repoDir = path.join(rootDir, "repo");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(videoDir, { recursive: true });

    try {
      await cloneRepo(this.config, cloneUrl, repoDir, {
        ref: options.ref,
        token: options.githubToken || this.config.githubToken,
      });
    } catch (err) {
      fs.rmSync(rootDir, { recursive: true, force: true });
      throw new Error(`Failed to clone repository "${displayUrl}": ${(err as Error).message}`);
    }

    let commitSha: string | undefined;
    try {
      const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
        cwd: repoDir,
        timeout: 15_000,
      });
      commitSha = stdout.trim();
    } catch {
      commitSha = undefined;
    }

    const analysisTarget = options.subdir
      ? resolveInsideRoot(repoDir, options.subdir)
      : repoDir;
    const repoAnalysis = analyzeRepo(analysisTarget, displayUrl, options.ref, commitSha);

    const inferredTitle =
      options.briefOverrides?.title ||
      repoAnalysis.name ||
      path.basename(displayUrl, ".git") ||
      "Product Launch Video";

    const brief: VideoBrief = {
      title: inferredTitle,
      description: options.briefOverrides?.description || repoAnalysis.description,
      websiteUrl: options.briefOverrides?.websiteUrl || repoAnalysis.homepage,
      aspectRatio: options.briefOverrides?.aspectRatio || "16:9",
      targetDurationSec: options.briefOverrides?.targetDurationSec || 20,
      brand: {
        primaryColor: repoAnalysis.detectedColors[0],
        secondaryColor: repoAnalysis.detectedColors[1],
        ...options.briefOverrides?.brand,
      },
      ...options.briefOverrides,
    };

    const now = new Date().toISOString();
    const manifest: WorkspaceManifest = {
      id,
      mode: "github-repo",
      createdAt: now,
      updatedAt: now,
      rootDir,
      assetsDir,
      videoDir,
      repoDir,
      attachedSkills: [],
      brief,
      assets: [],
      repoAnalysis,
    };
    this.saveManifest(manifest);

    // Copy top detected visual assets (logos/mascots/screenshots) into assets/ for easy direct reference
    const copyLimit = options.copyTopAssetsLimit ?? 8;
    const topVisuals = repoAnalysis.detectedAssets
      .filter((a) => (a.kind === "image" || a.kind === "svg") && a.sizeBytes <= 10 * 1024 * 1024)
      .slice(0, copyLimit);

    for (const asset of topVisuals) {
      const srcPath = resolveInsideRoot(analysisTarget, asset.relativePath);
      const uniqueName = sanitizeFilename(asset.relativePath.replace(/\//g, "__"));
      const destPath = path.join(assetsDir, uniqueName);
      if (fs.existsSync(srcPath) && fs.statSync(srcPath).isFile()) {
        fs.copyFileSync(srcPath, destPath);
        const { mimeType, kind } = inferMimeAndKind(uniqueName);
        manifest.assets.push({
          name: uniqueName,
          relativePath: `assets/${uniqueName}`,
          kind,
          sizeBytes: asset.sizeBytes,
          mimeType,
          source: "repo",
          sourceRef: `repo/${asset.relativePath}`,
          addedAt: new Date().toISOString(),
        });
      }
    }
    this.saveManifest(manifest);

    if (options.skills?.length) {
      for (const skillName of options.skills) {
        this.attachSkill(id, skillName);
      }
    }

    if (options.extraAssets?.length) {
      for (const extra of options.extraAssets) {
        await this.stageAsset(id, extra);
      }
    }

    return this.getWorkspace(id);
  }

  public attachSkill(workspaceId: string, skillName: string): WorkspaceManifest {
    const manifest = this.getWorkspace(workspaceId);
    const { skill } = this.skillRegistry.attachSkillToWorkspace(skillName, manifest.rootDir);
    if (!manifest.attachedSkills.includes(skill.name)) {
      manifest.attachedSkills.push(skill.name);
      this.saveManifest(manifest);
    }
    return manifest;
  }

  public async stageAsset(workspaceId: string, input: AssetInput): Promise<StagedAsset> {
    let content: Readable;
    let source: StagedAsset["source"];
    let mimeType = input.mimeType;

    if (input.url) {
      const response = await fetchPublic(input.url, {
        timeoutMs: this.config.commandTimeoutMs,
        allowPrivate: this.config.allowLocalSources,
      });
      content = response;
      source = "url";
      mimeType ??= response.headers["content-type"]?.split(";")[0];
    } else if (input.base64 !== undefined) {
      content = Readable.from(decodeBase64(input.base64));
      source = "base64";
    } else if (input.textContent !== undefined) {
      content = Readable.from([Buffer.from(input.textContent, "utf8")]);
      source = "text";
    } else if (input.localPath !== undefined && this.config.allowLocalSources) {
      content = fs.createReadStream(path.resolve(input.localPath));
      source = "file";
    } else {
      throw new Error("Asset input must specify one of: url, base64, or textContent.");
    }
    return this.storeAsset(workspaceId, input.name, content, {
      source,
      sourceRef: input.url,
      mimeType,
      role: input.role,
    });
  }

  /** Streams a file into the workspace. A partial or oversized file never replaces an existing one. */
  public async storeAsset(
    workspaceId: string,
    name: string,
    content: Readable,
    details: Pick<StagedAsset, "source"> & Partial<Pick<StagedAsset, "sourceRef" | "mimeType" | "role">>
  ): Promise<StagedAsset> {
    const role = details.role ?? "asset";
    const folder = role === "reference" ? "references" : "assets";
    const safeName = sanitizeFilename(name);
    let sizeBytes = 0;
    let destPath: string;
    let tmpPath: string | undefined;

    try {
      this.assertQuota();
      const dir = path.join(this.getWorkspace(workspaceId).rootDir, folder);
      fs.mkdirSync(dir, { recursive: true });
      destPath = resolveInsideRoot(dir, safeName);
      tmpPath = `${destPath}.${crypto.randomBytes(4).toString("hex")}.part`;
      const limit = details.source === "url" ? this.config.maxAssetDownloadBytes : this.config.maxUploadBytes;
      const maxBytes = Math.min(limit, this.freeBytes());
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          sizeBytes += chunk.byteLength;
          if (sizeBytes > maxBytes) {
            callback(new Error(maxBytes < limit ? "Not enough storage left for this file. Delete old workspaces with delete_workspace." : `Asset exceeds size limit (${Math.round(maxBytes / 1024 ** 2)} MB).`));
          } else {
            callback(null, chunk);
          }
        },
      });
      await pipeline(content, limiter, fs.createWriteStream(tmpPath));
      fs.renameSync(tmpPath, destPath);
    } catch (err) {
      // An upload shares its connection with the reply that will carry this error.
      if (details.source !== "upload") content.destroy();
      if (tmpPath) fs.rmSync(tmpPath, { force: true });
      throw err;
    }

    const record: StagedAsset = {
      name: safeName,
      relativePath: `${folder}/${safeName}`,
      ...inferMimeAndKind(safeName, details.mimeType),
      sizeBytes,
      source: details.source,
      sourceRef: details.sourceRef,
      role,
      addedAt: new Date().toISOString(),
    };
    // Read again: another upload may have finished while this one was streaming.
    const manifest = this.getWorkspace(workspaceId);
    manifest.assets = manifest.assets.filter((a) => a.relativePath !== record.relativePath);
    manifest.assets.push(record);
    this.saveManifest(manifest);
    return record;
  }

  /** Puts a finished result into assets/, so a composition can use it.  */
  public addResult(workspaceId: string, name: string, file: string): StagedAsset {
    const manifest = this.getWorkspace(workspaceId);
    const safeName = sanitizeFilename(name);
    const dest = resolveInsideRoot(manifest.assetsDir, safeName);
    this.assertQuota();
    fs.rmSync(dest, { force: true });
    fs.copyFileSync(file, dest, fs.constants.COPYFILE_FICLONE);
    const record: StagedAsset = {
      name: safeName,
      relativePath: `assets/${safeName}`,
      ...inferMimeAndKind(safeName),
      sizeBytes: fs.statSync(dest).size,
      source: "job",
      role: "asset",
      addedAt: new Date().toISOString(),
    };
    manifest.assets = [...manifest.assets.filter((a) => a.relativePath !== record.relativePath), record];
    this.saveManifest(manifest);
    return record;
  }

  /** Copies part of an installed skill, such as a recipe's source project, into the workspace. */
  public copySkillFiles(workspaceId: string, skillName: string, sourcePath: string, destPath: string): string[] {
    const manifest = this.getWorkspace(workspaceId);
    const source = this.skillRegistry.resolveSkillPath(skillName, sourcePath);
    const dest = resolveInsideRoot(manifest.rootDir, destPath);
    if (dest === path.resolve(manifest.rootDir)) throw new Error("Choose a destination folder, such as video/shots/01.");
    this.assertQuota();
    fs.cpSync(source, dest, { recursive: true });
    this.touch(workspaceId);
    return fs.statSync(dest).isDirectory()
      ? this.listFiles(workspaceId, destPath)
      : [path.relative(manifest.rootDir, dest)];
  }

  public listFiles(workspaceId: string, subdir = ".", maxFiles = 300): string[] {
    const manifest = this.getWorkspace(workspaceId);
    const targetDir = resolveInsideRoot(manifest.rootDir, subdir);
    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      throw new Error(`Directory not found in workspace: "${subdir}"`);
    }

    const ignored = new Set([".git", "node_modules", ".cache"]);
    const results: string[] = [];

    const walk = (dir: string): void => {
      if (results.length >= maxFiles) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (results.length >= maxFiles) return;
        if (ignored.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          results.push(path.relative(manifest.rootDir, full).split(path.sep).join("/"));
        }
      }
    };

    walk(targetDir);
    return results.sort();
  }

  public readFile(
    workspaceId: string,
    relativePath: string,
    startLine?: number,
    endLine?: number
  ): { path: string; content: string; totalLines: number; truncated: boolean } {
    const manifest = this.getWorkspace(workspaceId);
    const full = resolveInsideRoot(manifest.rootDir, relativePath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`File not found in workspace: "${relativePath}"`);
    }

    const head = readHead(full, 256 * 1024);
    let truncated = head.truncated;
    const lines = head.text.split(/\r?\n/);

    let slice = lines;
    if (startLine !== undefined || endLine !== undefined) {
      const from = Math.max(1, startLine ?? 1);
      const to = Math.min(lines.length, endLine ?? lines.length);
      slice = lines.slice(from - 1, to);
      truncated = truncated || to < lines.length || from > 1;
    }

    return {
      path: path.relative(manifest.rootDir, full).split(path.sep).join("/"),
      content: slice.join("\n"),
      totalLines: lines.length,
      truncated,
    };
  }

  public writeFile(
    workspaceId: string,
    relativePath: string,
    content: string
  ): { path: string; sizeBytes: number } {
    const manifest = this.getWorkspace(workspaceId);
    const full = resolveInsideRoot(manifest.rootDir, relativePath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    this.assertQuota(Buffer.byteLength(content));
    fs.writeFileSync(full, content, "utf8");
    this.touch(workspaceId);
    const stat = fs.statSync(full);
    return {
      path: path.relative(manifest.rootDir, full).split(path.sep).join("/"),
      sizeBytes: stat.size,
    };
  }

  public editFile(
    workspaceId: string,
    relativePath: string,
    findText: string,
    replaceText: string,
    replaceAll = false
  ): { path: string; replacements: number } {
    const manifest = this.getWorkspace(workspaceId);
    const full = resolveInsideRoot(manifest.rootDir, relativePath);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`File not found in workspace: "${relativePath}"`);
    }
    if (fs.statSync(full).size > MAX_EDIT_BYTES) throw new Error(`"${relativePath}" is too large to edit.`);
    const original = fs.readFileSync(full, "utf8");
    if (!original.includes(findText)) {
      throw new Error(`Target text not found in "${relativePath}".`);
    }

    let replacements = 0;
    let updated: string;
    if (replaceAll) {
      const parts = original.split(findText);
      replacements = parts.length - 1;
      updated = parts.join(replaceText);
    } else {
      replacements = 1;
      updated = original.replace(findText, () => replaceText);
    }

    fs.writeFileSync(full, updated, "utf8");
    this.touch(workspaceId);
    return {
      path: path.relative(manifest.rootDir, full).split(path.sep).join("/"),
      replacements,
    };
  }
}
