import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { VideoEngine } from "../types.js";

export interface ParsedSkillMd {
  name: string;
  description: string;
  frontmatter: Record<string, unknown>;
  body: string;
  raw: string;
  engineHint: VideoEngine;
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseSkillMd(rawContent: string, fallbackName: string): ParsedSkillMd {
  let frontmatter: Record<string, unknown> = {};
  let body = rawContent;

  const match = rawContent.match(FRONTMATTER_REGEX);
  if (match) {
    try {
      const parsed = YAML.parse(match[1]);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        frontmatter = parsed as Record<string, unknown>;
      }
    } catch {
      frontmatter = {};
    }
    body = match[2] ?? "";
  }

  const name =
    typeof frontmatter.name === "string" && frontmatter.name.trim()
      ? frontmatter.name.trim()
      : fallbackName;

  let description = "";
  if (typeof frontmatter.description === "string" && frontmatter.description.trim()) {
    description = frontmatter.description.trim();
  } else {
    const firstParagraph = body
      .split(/\r?\n\r?\n/)
      .map((s) => s.replace(/^#+\s*/, "").trim())
      .find((s) => s.length > 0);
    description = firstParagraph ? firstParagraph.slice(0, 280) : `Video skill ${name}`;
  }

  const engineHint = inferEngineHint(rawContent, name);

  return {
    name,
    description,
    frontmatter,
    body,
    raw: rawContent,
    engineHint,
  };
}

export function inferEngineHint(content: string, name: string): VideoEngine {
  const haystack = `${name}\n${content}`.toLowerCase();
  if (haystack.includes("hyperframes") || haystack.includes("npx hyperframes")) {
    return "hyperframes";
  }
  if (haystack.includes("remotion") || haystack.includes("@remotion/")) {
    return "remotion";
  }
  if (haystack.includes("openmontage")) {
    return "openmontage";
  }
  if (haystack.includes("playwright") || haystack.includes("gsap") || haystack.includes("<html")) {
    return "html-playwright";
  }
  if (haystack.includes("ffmpeg")) {
    return "ffmpeg";
  }
  return "html-playwright";
}

const IGNORED_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", ".cache"]);

export function listRelativeFiles(rootDir: string, maxFiles = 500): string[] {
  const results: string[] = [];

  function walk(currentDir: string): void {
    if (results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxFiles) return;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        results.push(path.relative(rootDir, fullPath).split(path.sep).join("/"));
      }
    }
  }

  walk(rootDir);
  return results.sort();
}

export function discoverSkillDirs(searchRoot: string, maxDepth = 5): string[] {
  const found = new Set<string>();

  function walk(dir: string, depth: number): void {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const hasSkillMd = entries.some(
      (e) => e.isFile() && e.name.toLowerCase() === "skill.md"
    );
    if (hasSkillMd) {
      found.add(dir);
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (IGNORED_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), depth + 1);
    }
  }

  walk(searchRoot, 0);
  return Array.from(found).sort();
}
