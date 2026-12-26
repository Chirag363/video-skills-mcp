import fs from "node:fs";
import path from "node:path";

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** Resolves a path under `rootDir` and rejects anything that leaves it, including through a symlink. */
export function resolveInsideRoot(rootDir: string, relativePath: string): string {
  if (relativePath.includes("\0")) {
    throw new Error("Invalid path: null byte not allowed.");
  }
  const root = path.resolve(rootDir);
  const candidate = path.resolve(root, relativePath || ".");
  if (!isInside(root, candidate)) {
    throw new Error(`Path escapes workspace boundary: "${relativePath}"`);
  }

  // The file may not exist yet, so check the deepest part of the path that does. lstat also sees dangling links.
  let existing = candidate;
  while (existing !== root && !fs.lstatSync(existing, { throwIfNoEntry: false })) {
    existing = path.dirname(existing);
  }
  if (fs.existsSync(root)) {
    let real: string;
    try {
      real = fs.realpathSync(existing);
    } catch {
      throw new Error(`Broken link in path: "${relativePath}"`);
    }
    if (!isInside(fs.realpathSync(root), real)) {
      throw new Error(`Symlink escapes workspace boundary: "${relativePath}"`);
    }
  }
  return candidate;
}

/** Resolves a single folder name directly under `rootDir`; "." and nested paths are not ids. */
export function resolveIdDir(rootDir: string, id: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) {
    throw new Error(`Invalid id: "${id}"`);
  }
  return path.join(path.resolve(rootDir), id);
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^a-zA-Z0-9._-]+/g, "_");
  if (!base || base === "." || base === "..") {
    return "asset.bin";
  }
  return base;
}

/** The start of a text file, without reading the rest of it. */
export function readHead(file: string, maxBytes: number): { text: string; truncated: boolean } {
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(Math.min(maxBytes, fs.fstatSync(fd).size));
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    return { text: buffer.toString("utf8", 0, length), truncated: fs.fstatSync(fd).size > maxBytes };
  } finally {
    fs.closeSync(fd);
  }
}
