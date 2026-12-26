import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ServerConfig } from "../config.js";
import { findPreset, SKILL_PRESETS } from "../catalog/presets.js";
import { InstalledSkill, SkillPreset, VideoEngine } from "../types.js";
import { discoverSkillDirs, listRelativeFiles, parseSkillMd } from "./parser.js";

const execFileAsync = promisify(execFile);

interface PersistedRegistry {
  version: 1;
  skills: Record<string, InstalledSkill>;
}

export interface InstallSkillOptions {
  source: string;
  skillFilter?: string;
  subpath?: string;
  force?: boolean;
  githubToken?: string;
}

export interface InstallSkillResult {
  installed: InstalledSkill[];
  sourceResolved: string;
  methodUsed: "npx-skills" | "git-clone" | "local-copy";
  warnings: string[];
}

function sanitizeSkillSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "skill";
}

function parseGitHubTreeUrl(input: string): {
  cloneUrl: string;
  branch?: string;
  subpath?: string;
} | null {
  const treeMatch = input.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/tree\/([^/]+)\/(.+?)\/?$/i
  );
  if (treeMatch) {
    return {
      cloneUrl: `https://github.com/${treeMatch[1]}/${treeMatch[2]}.git`,
      branch: treeMatch[3],
      subpath: treeMatch[4],
    };
  }
  const repoMatch = input.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (repoMatch) {
    return {
      cloneUrl: `https://github.com/${repoMatch[1]}/${repoMatch[2]}.git`,
    };
  }
  const shorthandMatch = input.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)(?:@(.+))?$/);
  if (shorthandMatch && !fs.existsSync(input)) {
    return {
      cloneUrl: `https://github.com/${shorthandMatch[1]}/${shorthandMatch[2]}.git`,
    };
  }
  return null;
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      try {
        const real = fs.realpathSync(srcPath);
        const stat = fs.statSync(real);
        if (stat.isDirectory()) {
          copyDirRecursive(real, destPath);
        } else if (stat.isFile()) {
          fs.copyFileSync(real, destPath);
        }
      } catch {
        // Ignore broken symlinks inside upstream skill repos
      }
    }
  }
}

export class SkillRegistry {
  private readonly registryFile: string;
  private skills = new Map<string, InstalledSkill>();

  constructor(private readonly config: ServerConfig) {
    this.registryFile = path.join(config.skillsDir, "registry.json");
    fs.mkdirSync(config.skillsDir, { recursive: true });
    this.loadAndScan();
  }

  private loadAndScan(): void {
    const existingMeta = new Map<string, Partial<InstalledSkill>>();
    if (fs.existsSync(this.registryFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.registryFile, "utf8")) as PersistedRegistry;
        for (const [key, value] of Object.entries(raw.skills || {})) {
          existingMeta.set(key, value);
        }
      } catch {
        // Recompute from disk if corrupted
      }
    }

    this.skills.clear();

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(this.config.skillsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillDir = path.join(this.config.skillsDir, entry.name);
      const skillMdPath = this.findSkillMdInDir(skillDir);
      if (!skillMdPath) continue;

      const raw = fs.readFileSync(skillMdPath, "utf8");
      const parsed = parseSkillMd(raw, entry.name);
      const prev = existingMeta.get(parsed.name) || existingMeta.get(entry.name);

      const record: InstalledSkill = {
        name: parsed.name,
        description: parsed.description,
        dir: skillDir,
        skillMdPath,
        source: prev?.source || "local",
        presetId: prev?.presetId,
        installedAt: prev?.installedAt || new Date().toISOString(),
        engineHint: prev?.engineHint || parsed.engineHint,
        files: listRelativeFiles(skillDir),
        frontmatter: parsed.frontmatter,
      };
      this.skills.set(record.name.toLowerCase(), record);
    }

    this.save();
  }

  private findSkillMdInDir(dir: string): string | undefined {
    for (const candidate of ["SKILL.md", "skill.md"]) {
      const full = path.join(dir, candidate);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        return full;
      }
    }
    return undefined;
  }

  private save(): void {
    const payload: PersistedRegistry = {
      version: 1,
      skills: Object.fromEntries(
        Array.from(this.skills.values()).map((s) => [s.name, s])
      ),
    };
    fs.writeFileSync(this.registryFile, JSON.stringify(payload, null, 2), "utf8");
  }

  public listCatalog(category?: string): Array<SkillPreset & { installed: boolean; installedSkillNames: string[] }> {
    const installedList = this.listInstalled();
    return SKILL_PRESETS.filter((preset) => {
      if (!category) return true;
      const q = category.toLowerCase();
      return (
        preset.categories.some((c) => c.toLowerCase().includes(q)) ||
        preset.recommendedEngine.toLowerCase().includes(q) ||
        preset.name.toLowerCase().includes(q)
      );
    }).map((preset) => {
      const matching = installedList
        .filter(
          (s) =>
            s.presetId === preset.id ||
            s.source.toLowerCase().includes(preset.repo.toLowerCase()) ||
            s.name.toLowerCase() === preset.id.toLowerCase()
        )
        .map((s) => s.name);
      return {
        ...preset,
        installed: matching.length > 0,
        installedSkillNames: matching,
      };
    });
  }

  public listInstalled(): InstalledSkill[] {
    return Array.from(this.skills.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  public getSkill(name: string): InstalledSkill | undefined {
    const direct = this.skills.get(name.trim().toLowerCase());
    if (direct) return direct;
    const slug = sanitizeSkillSlug(name);
    for (const skill of this.skills.values()) {
      if (sanitizeSkillSlug(skill.name) === slug || path.basename(skill.dir) === slug) {
        return skill;
      }
    }
    return undefined;
  }

  public getSkillInstructions(name: string): {
    skill: InstalledSkill;
    content: string;
    files: string[];
  } {
    const skill = this.getSkill(name);
    if (!skill) {
      throw new Error(
        `Skill "${name}" is not installed. Call list_installed_skills or install_skill first.`
      );
    }
    const content = fs.readFileSync(skill.skillMdPath, "utf8");
    const files = listRelativeFiles(skill.dir);
    return { skill, content, files };
  }

  public readSkillFile(skillName: string, relativeFilePath: string): {
    path: string;
    content: string;
    truncated: boolean;
  } {
    const skill = this.getSkill(skillName);
    if (!skill) {
      throw new Error(`Skill "${skillName}" is not installed.`);
    }
    const resolved = path.resolve(skill.dir, relativeFilePath);
    const rootWithSep = skill.dir.endsWith(path.sep) ? skill.dir : skill.dir + path.sep;
    if (resolved !== skill.dir && !resolved.startsWith(rootWithSep)) {
      throw new Error(`Path traversal rejected: ${relativeFilePath}`);
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`File "${relativeFilePath}" does not exist in skill "${skill.name}".`);
    }
    const buf = fs.readFileSync(resolved);
    const maxBytes = 128 * 1024;
    const truncated = buf.byteLength > maxBytes;
    const content = buf.subarray(0, maxBytes).toString("utf8");
    return {
      path: path.relative(skill.dir, resolved).split(path.sep).join("/"),
      content,
      truncated,
    };
  }

  public removeSkill(name: string): boolean {
    const skill = this.getSkill(name);
    if (!skill) return false;
    fs.rmSync(skill.dir, { recursive: true, force: true });
    this.skills.delete(skill.name.toLowerCase());
    this.save();
    return true;
  }

  public attachSkillToWorkspace(skillName: string, workspaceRoot: string): {
    skill: InstalledSkill;
    attachedPath: string;
  } {
    const skill = this.getSkill(skillName);
    if (!skill) {
      throw new Error(`Skill "${skillName}" is not installed.`);
    }
    const slug = sanitizeSkillSlug(skill.name);
    const agentsDest = path.join(workspaceRoot, ".agents", "skills", slug);
    fs.rmSync(agentsDest, { recursive: true, force: true });
    copyDirRecursive(skill.dir, agentsDest);

    // Also link under .claude/skills/<slug> for skills that look in .claude/skills
    const claudeParent = path.join(workspaceRoot, ".claude", "skills");
    fs.mkdirSync(claudeParent, { recursive: true });
    const claudeDest = path.join(claudeParent, slug);
    fs.rmSync(claudeDest, { recursive: true, force: true });
    try {
      fs.symlinkSync(agentsDest, claudeDest, "dir");
    } catch {
      copyDirRecursive(skill.dir, claudeDest);
    }

    return { skill, attachedPath: agentsDest };
  }

  public async installSkill(options: InstallSkillOptions): Promise<InstallSkillResult> {
    const warnings: string[] = [];
    const preset = findPreset(options.source);
    let resolvedSource = options.source.trim();
    let skillFilter = options.skillFilter?.trim();
    let subpath = options.subpath?.trim();
    let presetId: string | undefined;
    let engineOverride: VideoEngine | undefined;

    if (preset) {
      presetId = preset.id;
      resolvedSource = preset.repo;
      if (!skillFilter && preset.skillFlag) skillFilter = preset.skillFlag;
      if (!subpath && preset.subpath) subpath = preset.subpath;
      engineOverride = preset.recommendedEngine;
    }

    // Parse shorthand `owner/repo@skillName`
    const atMatch = resolvedSource.match(/^([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)@(.+)$/);
    if (atMatch && !fs.existsSync(resolvedSource)) {
      resolvedSource = atMatch[1];
      if (!skillFilter) skillFilter = atMatch[2];
    }

    // Case A: Local directory path
    const localCandidate = path.resolve(resolvedSource);
    if (fs.existsSync(localCandidate) && fs.statSync(localCandidate).isDirectory()) {
      const targetRoot = subpath ? path.join(localCandidate, subpath) : localCandidate;
      const installed = this.ingestSkillDirs(
        targetRoot,
        resolvedSource,
        skillFilter,
        presetId,
        engineOverride,
        options.force ?? true
      );
      if (installed.length === 0) {
        throw new Error(`No SKILL.md files found inside local directory: ${targetRoot}`);
      }
      return {
        installed,
        sourceResolved: localCandidate,
        methodUsed: "local-copy",
        warnings,
      };
    }

    const tmpStaging = fs.mkdtempSync(path.join(os.tmpdir(), "video-skill-install-"));
    try {
      const preferGit = preset?.installMethod === "git-clone";

      // Case B: Try `npx skills add` first when appropriate
      if (!preferGit) {
        try {
          const args = ["--yes", "skills", "add", resolvedSource, "--yes"];
          if (skillFilter) {
            args.push("--skill", skillFilter);
          } else {
            args.push("--all");
          }

          await execFileAsync("npx", args, {
            cwd: tmpStaging,
            timeout: this.config.commandTimeoutMs,
            env: {
              ...process.env,
              DISABLE_TELEMETRY: "1",
              DO_NOT_TRACK: "1",
              CI: "true",
            },
          });

          const installed = this.ingestSkillDirs(
            tmpStaging,
            resolvedSource,
            skillFilter,
            presetId,
            engineOverride,
            options.force ?? true
          );

          if (installed.length > 0) {
            return {
              installed,
              sourceResolved: resolvedSource,
              methodUsed: "npx-skills",
              warnings,
            };
          }
          warnings.push("npx skills add completed but produced no SKILL.md files; falling back to git clone.");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          warnings.push(`npx skills add fallback triggered: ${msg.slice(0, 240)}`);
        }
      }

      // Case C: Shallow git clone fallback (works for OpenMontage, custom repo layouts, or offline npx issues)
      const parsedGit = parseGitHubTreeUrl(resolvedSource);
      const cloneUrl = parsedGit?.cloneUrl || resolvedSource;
      const effectiveSubpath = subpath || parsedGit?.subpath;
      const branch = parsedGit?.branch;

      const cloneTarget = path.join(tmpStaging, "repo");
      const token = options.githubToken || this.config.githubToken;
      const cloneArgs = ["clone", "--depth", "1"];
      if (branch) {
        cloneArgs.push("--branch", branch);
      }

      const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
      let authenticatedUrl = cloneUrl;
      if (token && cloneUrl.startsWith("https://github.com/")) {
        authenticatedUrl = cloneUrl.replace(
          "https://github.com/",
          `https://x-access-token:${token}@github.com/`
        );
      }

      cloneArgs.push(authenticatedUrl, cloneTarget);

      await execFileAsync("git", cloneArgs, {
        cwd: tmpStaging,
        timeout: this.config.commandTimeoutMs,
        env,
      });

      const scanRoot = effectiveSubpath ? path.join(cloneTarget, effectiveSubpath) : cloneTarget;
      if (!fs.existsSync(scanRoot)) {
        throw new Error(`Subpath "${effectiveSubpath}" not found in cloned repository.`);
      }

      let installed = this.ingestSkillDirs(
        scanRoot,
        resolvedSource,
        skillFilter,
        presetId,
        engineOverride,
        options.force ?? true
      );

      // If repo has no SKILL.md (e.g. a directory repo or tool repo with README.md), synthesize a wrapper SKILL.md
      if (installed.length === 0) {
        const readmePath = ["README.md", "AGENT_GUIDE.md", "readme.md"]
          .map((f) => path.join(scanRoot, f))
          .find((p) => fs.existsSync(p));
        if (readmePath) {
          const fallbackName = preset?.id || sanitizeSkillSlug(path.basename(cloneUrl, ".git"));
          const synthDir = path.join(tmpStaging, "synth", fallbackName);
          copyDirRecursive(scanRoot, synthDir);
          const readmeContent = fs.readFileSync(readmePath, "utf8");
          const synthSkillMd = [
            "---",
            `name: ${fallbackName}`,
            `description: ${preset?.description || `Imported repository skill from ${resolvedSource}`}`,
            "---",
            "",
            readmeContent,
          ].join("\n");
          fs.writeFileSync(path.join(synthDir, "SKILL.md"), synthSkillMd, "utf8");
          warnings.push(
            `Repository had no SKILL.md; wrapped ${path.basename(readmePath)} as SKILL.md for "${fallbackName}".`
          );
          installed = this.ingestSkillDirs(
            synthDir,
            resolvedSource,
            undefined,
            presetId,
            engineOverride,
            options.force ?? true
          );
        }
      }

      if (installed.length === 0) {
        throw new Error(`No skills (SKILL.md) found in ${resolvedSource}`);
      }

      return {
        installed,
        sourceResolved: cloneUrl,
        methodUsed: "git-clone",
        warnings,
      };
    } finally {
      fs.rmSync(tmpStaging, { recursive: true, force: true });
    }
  }

  private ingestSkillDirs(
    searchRoot: string,
    source: string,
    skillFilter: string | undefined,
    presetId: string | undefined,
    engineOverride: VideoEngine | undefined,
    force: boolean
  ): InstalledSkill[] {
    const dirs = discoverSkillDirs(searchRoot);
    const installed: InstalledSkill[] = [];
    const filterNorm = skillFilter?.trim().toLowerCase();

    for (const dir of dirs) {
      const skillMdPath = this.findSkillMdInDir(dir);
      if (!skillMdPath) continue;
      const raw = fs.readFileSync(skillMdPath, "utf8");
      const fallbackName = path.basename(dir);
      const parsed = parseSkillMd(raw, fallbackName);

      if (filterNorm) {
        const matchesName =
          parsed.name.toLowerCase() === filterNorm ||
          fallbackName.toLowerCase() === filterNorm ||
          sanitizeSkillSlug(parsed.name) === sanitizeSkillSlug(filterNorm);
        if (!matchesName) continue;
      }

      const slug = sanitizeSkillSlug(parsed.name);
      const destDir = path.join(this.config.skillsDir, slug);
      if (fs.existsSync(destDir)) {
        if (!force) {
          const existing = this.skills.get(parsed.name.toLowerCase());
          if (existing) {
            installed.push(existing);
            continue;
          }
        }
        fs.rmSync(destDir, { recursive: true, force: true });
      }

      copyDirRecursive(dir, destDir);
      const finalSkillMd = this.findSkillMdInDir(destDir) || path.join(destDir, "SKILL.md");

      const record: InstalledSkill = {
        name: parsed.name,
        description: parsed.description,
        dir: destDir,
        skillMdPath: finalSkillMd,
        source,
        presetId,
        installedAt: new Date().toISOString(),
        engineHint: engineOverride && engineOverride !== "custom" ? engineOverride : parsed.engineHint,
        files: listRelativeFiles(destDir),
        frontmatter: parsed.frontmatter,
      };
      this.skills.set(record.name.toLowerCase(), record);
      installed.push(record);
    }

    if (installed.length > 0) {
      this.save();
    }
    return installed;
  }
}
