import fs from "node:fs";
import path from "node:path";

export function resolveInsideRoot(rootDir: string, relativePath: string): string {
  if (relativePath.includes("\0")) {
    throw new Error("Invalid path: null byte not allowed.");
  }
  const normalizedRoot = path.resolve(rootDir);
  const candidate = path.resolve(normalizedRoot, relativePath || ".");
  const rootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : normalizedRoot + path.sep;

  if (candidate !== normalizedRoot && !candidate.startsWith(rootWithSep)) {
    throw new Error(`Path escapes workspace boundary: "${relativePath}"`);
  }

  // Also check realpath for existing paths to prevent symlink escapes
  if (fs.existsSync(candidate)) {
    const realRoot = fs.realpathSync(normalizedRoot);
    const realCandidate = fs.realpathSync(candidate);
    const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
    if (realCandidate !== realRoot && !realCandidate.startsWith(realRootWithSep)) {
      throw new Error(`Symlink escapes workspace boundary: "${relativePath}"`);
    }
  }

  return candidate;
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._-]+/g, "_");
  if (!base || base === "." || base === "..") {
    return "asset.bin";
  }
  return base;
}
