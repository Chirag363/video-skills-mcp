import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { promisify } from "node:util";
import { ServerConfig } from "../config.js";
import { SkillRegistry } from "../skills/registry.js";
import { StagedAsset, VideoBrief, WorkspaceManifest } from "../types.js";
import { analyzeRepo } from "./repoAnalyzer.js";
import { resolveInsideRoot, sanitizeFilename } from "./safePath.js";

const execFileAsync = promisify(execFile);

export interface AssetInput {
  name: string;
  url?: string;
  base64?: string;
  textContent?: string;
  mimeType?: string;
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

function normalizeRepoUrl(input: string): { displayUrl: string; cloneUrl: string } {
  const trimmed = input.trim();
  // Local git repo path (useful for tests & local bare repos)
  if (fs.existsSync(trimmed) || trimmed.startsWith("file://")) {
    return { displayUrl: trimmed, cloneUrl: trimmed };
  }
  // GitHub shorthand owner/repo
  const shorthand = trimmed.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/);
  if (shorthand) {
    const url = `https://github.com/${shorthand[1]}/${shorthand[2]}`;
    return { displayUrl: url, cloneUrl: `${url}.git` };
  }
  // Strip any credentials from displayUrl
  const displayUrl = trimmed.replace(/\/\/[^/@]+@/, "//");
  return { displayUrl, cloneUrl: trimmed };
}

function sanitizeWorkspaceId(id?: string): string {
  if (id) {
    const cleaned = id.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 64);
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
    return path.join(this.config.workspacesDir, workspaceId, "manifest.json");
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
    return JSON.parse(fs.readFileSync(file, "utf8")) as WorkspaceManifest;
  }

  public listWorkspaces(): WorkspaceManifest[] {
    if (!fs.existsSync(this.config.workspacesDir)) return [];
    const results: WorkspaceManifest[] = [];
    for (const entry of fs.readdirSync(this.config.workspacesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const mPath = this.manifestPath(entry.name);
      if (fs.existsSync(mPath)) {
        try {
          results.push(JSON.parse(fs.readFileSync(mPath, "utf8")) as WorkspaceManifest);
        } catch {
          // Skip invalid manifest
        }
      }
    }
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public deleteWorkspace(workspaceId: string): boolean {
    const wsDir = resolveInsideRoot(this.config.workspacesDir, workspaceId);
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
    const rootDir = resolveInsideRoot(this.config.workspacesDir, id);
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
    const rootDir = resolveInsideRoot(this.config.workspacesDir, id);
    if (fs.existsSync(rootDir)) {
      throw new Error(`Workspace "${id}" already exists.`);
    }

    const assetsDir = path.join(rootDir, "assets");
    const videoDir = path.join(rootDir, "video");
    const repoDir = path.join(rootDir, "repo");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(videoDir, { recursive: true });

    const { displayUrl, cloneUrl } = normalizeRepoUrl(options.repoUrl);
    const token = options.githubToken || this.config.githubToken;

    let effectiveCloneUrl = cloneUrl;
    if (token && cloneUrl.startsWith("https://github.com/")) {
      effectiveCloneUrl = cloneUrl.replace(
        "https://github.com/",
        `https://x-access-token:${token}@github.com/`
      );
    }

    const cloneArgs = ["clone", "--depth", "1"];
    if (options.ref) {
      cloneArgs.push("--branch", options.ref);
    }
    cloneArgs.push(effectiveCloneUrl, repoDir);

    try {
      await execFileAsync("git", cloneArgs, {
        cwd: rootDir,
        timeout: this.config.commandTimeoutMs,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
    } catch (err) {
      fs.rmSync(rootDir, { recursive: true, force: true });
      const rawMsg = err instanceof Error ? err.message : String(err);
      // Redact any token from error message
      const safeMsg = token ? rawMsg.replaceAll(token, "***") : rawMsg;
      throw new Error(`Failed to clone repository "${displayUrl}": ${safeMsg}`);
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
    const manifest = this.getWorkspace(workspaceId);
    const safeName = sanitizeFilename(input.name);
    const destPath = resolveInsideRoot(manifest.assetsDir, safeName);

    let sizeBytes: number;
    let source: StagedAsset["source"];
    let sourceRef: string | undefined;
    let detectedMime = input.mimeType;

    if (input.url) {
      const response = await fetch(input.url, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        throw new Error(`Failed to fetch asset URL (${response.status}): ${input.url}`);
      }
      const contentLength = Number(response.headers.get("content-length") || "0");
      if (contentLength > this.config.maxAssetDownloadBytes) {
        throw new Error(
          `Asset exceeds max download size (${Math.round(this.config.maxAssetDownloadBytes / (1024 * 1024))} MB).`
        );
      }

      const maxBytes = this.config.maxAssetDownloadBytes;
      const tmpPath = `${destPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.part`;
      let downloaded = 0;

      try {
        if (!response.body) {
          fs.writeFileSync(tmpPath, Buffer.alloc(0));
        } else {
          const byteLimiter = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              downloaded += chunk.byteLength;
              if (downloaded > maxBytes) {
                callback(new Error("Downloaded asset exceeds size limit."));
                return;
              }
              callback(null, chunk);
            },
          });
          const sourceStream = Readable.fromWeb(response.body as unknown as WebReadableStream);
          const outStream = fs.createWriteStream(tmpPath);
          await pipeline(sourceStream, byteLimiter, outStream);
        }
        fs.renameSync(tmpPath, destPath);
      } catch (err) {
        fs.rmSync(tmpPath, { force: true });
        throw err;
      }

      sizeBytes = downloaded;
      source = "url";
      sourceRef = input.url;
      detectedMime = detectedMime || response.headers.get("content-type")?.split(";")[0];
    } else if (input.base64 !== undefined) {
      const cleaned = input.base64.replace(/^data:[^;]+;base64,/, "");
      const buffer = Buffer.from(cleaned, "base64");
      fs.writeFileSync(destPath, buffer);
      sizeBytes = buffer.byteLength;
      source = "base64";
    } else if (input.textContent !== undefined) {
      const buffer = Buffer.from(input.textContent, "utf8");
      fs.writeFileSync(destPath, buffer);
      sizeBytes = buffer.byteLength;
      source = "text";
    } else {
      throw new Error("Asset input must specify one of: url, base64, or textContent.");
    }

    const { mimeType, kind } = inferMimeAndKind(safeName, detectedMime);

    const record: StagedAsset = {
      name: safeName,
      relativePath: `assets/${safeName}`,
      kind,
      sizeBytes,
      mimeType,
      source,
      sourceRef,
      addedAt: new Date().toISOString(),
    };

    manifest.assets = manifest.assets.filter((a) => a.name !== safeName);
    manifest.assets.push(record);
    this.saveManifest(manifest);

    return record;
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

    const buf = fs.readFileSync(full);
    const maxBytes = 256 * 1024;
    let truncated = buf.byteLength > maxBytes;
    const text = buf.subarray(0, maxBytes).toString("utf8");
    const lines = text.split(/\r?\n/);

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
    fs.writeFileSync(full, content, "utf8");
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
      updated = original.replace(findText, replaceText);
    }

    fs.writeFileSync(full, updated, "utf8");
    return {
      path: path.relative(manifest.rootDir, full).split(path.sep).join("/"),
      replacements,
    };
  }
}
