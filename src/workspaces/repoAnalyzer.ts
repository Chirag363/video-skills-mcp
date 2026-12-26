import fs from "node:fs";
import path from "node:path";
import { RepoAnalysis, RepoAssetEntry, StagedAsset } from "../types.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "dist",
  "build",
  "coverage",
  ".turbo",
  ".cache",
  "vendor",
  "target",
  "__pycache__",
  ".venv",
  "venv",
]);

const EXT_TO_KIND: Record<string, StagedAsset["kind"]> = {
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".webp": "image",
  ".gif": "image",
  ".avif": "image",
  ".ico": "image",
  ".svg": "svg",
  ".mp4": "video",
  ".webm": "video",
  ".mov": "video",
  ".mp3": "audio",
  ".wav": "audio",
  ".ogg": "audio",
  ".m4a": "audio",
  ".woff": "font",
  ".woff2": "font",
  ".ttf": "font",
  ".otf": "font",
};

const HEX_COLOR_RE = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;

function assetPriorityScore(relPath: string): number {
  const lower = relPath.toLowerCase();
  let score = 0;
  if (lower.includes("logo")) score += 50;
  if (lower.includes("mascot") || lower.includes("brand")) score += 45;
  if (lower.includes("hero") || lower.includes("screenshot") || lower.includes("demo")) score += 35;
  if (lower.includes("icon") || lower.includes("og") || lower.includes("banner")) score += 25;
  if (lower.startsWith("public/") || lower.startsWith("assets/") || lower.startsWith("docs/")) {
    score += 15;
  }
  if (lower.endsWith(".svg")) score += 10;
  return score;
}

export function analyzeRepo(
  repoDir: string,
  repoUrl: string,
  ref?: string,
  commitSha?: string
): RepoAnalysis {
  const topLevelEntries = fs
    .readdirSync(repoDir, { withFileTypes: true })
    .filter((e) => e.name !== ".git")
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    .sort();

  let name: string | undefined;
  let description: string | undefined;
  let homepage: string | undefined;
  let packageScripts: Record<string, string> | undefined;
  const detectedFrameworks = new Set<string>();

  const pkgPath = path.join(repoDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
      if (typeof pkg.name === "string") name = pkg.name;
      if (typeof pkg.description === "string") description = pkg.description;
      if (typeof pkg.homepage === "string") homepage = pkg.homepage;
      if (pkg.scripts && typeof pkg.scripts === "object") {
        packageScripts = pkg.scripts as Record<string, string>;
      }
      const deps = {
        ...(pkg.dependencies as Record<string, string> | undefined),
        ...(pkg.devDependencies as Record<string, string> | undefined),
      };
      const depKeys = Object.keys(deps);
      const checks: Array<[string, string]> = [
        ["next", "Next.js"],
        ["react", "React"],
        ["vue", "Vue"],
        ["svelte", "Svelte"],
        ["astro", "Astro"],
        ["vite", "Vite"],
        ["tailwindcss", "Tailwind CSS"],
        ["remotion", "Remotion"],
        ["hyperframes", "HyperFrames"],
        ["three", "Three.js"],
        ["gsap", "GSAP"],
        ["framer-motion", "Framer Motion"],
      ];
      for (const [dep, label] of checks) {
        if (depKeys.some((k) => k === dep || k.startsWith(`@${dep}/`))) {
          detectedFrameworks.add(label);
        }
      }
    } catch {
      // Ignore invalid package.json
    }
  }

  // README excerpt
  let readmeExcerpt: string | undefined;
  for (const candidate of ["README.md", "readme.md", "Readme.md", "README.MD"]) {
    const full = path.join(repoDir, candidate);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const raw = fs.readFileSync(full, "utf8");
      readmeExcerpt = raw.slice(0, 4000);
      if (!homepage) {
        const urlMatch = raw.match(/https?:\/\/(?!(?:github\.com|img\.shields\.io|badge))[^\s)"'>]+/i);
        if (urlMatch) homepage = urlMatch[0];
      }
      break;
    }
  }

  // Walk repository for assets & color tokens
  const detectedAssets: RepoAssetEntry[] = [];
  const colorCounts = new Map<string, number>();
  let scannedFiles = 0;
  const maxScannedFiles = 3000;

  function walk(dir: string, depth: number): void {
    if (depth > 6 || scannedFiles >= maxScannedFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (scannedFiles >= maxScannedFiles) return;
      if (IGNORED_DIRS.has(entry.name)) continue;

      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        scannedFiles++;
        const rel = path.relative(repoDir, fullPath).split(path.sep).join("/");
        const ext = path.extname(entry.name).toLowerCase();

        const kind = EXT_TO_KIND[ext];
        if (kind) {
          try {
            const stat = fs.statSync(fullPath);
            detectedAssets.push({
              relativePath: rel,
              kind,
              sizeBytes: stat.size,
            });
          } catch {
            // Skip unreadable asset
          }
        }

        const lowerName = entry.name.toLowerCase();
        if (
          ext === ".css" ||
          ext === ".scss" ||
          lowerName.startsWith("tailwind.config") ||
          lowerName.includes("theme") ||
          lowerName.includes("tokens")
        ) {
          try {
            const stat = fs.statSync(fullPath);
            if (stat.size <= 128 * 1024) {
              const content = fs.readFileSync(fullPath, "utf8");
              const matches = content.match(HEX_COLOR_RE) || [];
              for (const hex of matches) {
                const norm = hex.toLowerCase();
                if (norm === "#fff" || norm === "#ffffff" || norm === "#000" || norm === "#000000") {
                  continue;
                }
                colorCounts.set(norm, (colorCounts.get(norm) || 0) + 1);
              }
            }
          } catch {
            // Ignore unreadable style file
          }
        }
      }
    }
  }

  walk(repoDir, 0);

  detectedAssets.sort((a, b) => {
    const scoreDiff = assetPriorityScore(b.relativePath) - assetPriorityScore(a.relativePath);
    if (scoreDiff !== 0) return scoreDiff;
    return a.relativePath.localeCompare(b.relativePath);
  });

  const detectedColors = Array.from(colorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([color]) => color);

  return {
    repoUrl,
    ref,
    commitSha,
    name,
    description,
    homepage,
    readmeExcerpt,
    packageScripts,
    detectedFrameworks: Array.from(detectedFrameworks).sort(),
    detectedColors,
    detectedAssets: detectedAssets.slice(0, 120),
    topLevelEntries,
  };
}
