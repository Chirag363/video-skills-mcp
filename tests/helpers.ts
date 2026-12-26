import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureDataDirs, loadConfig, ServerConfig } from "../src/config.js";

export function tempDir(name: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)));
}

/** A config for an HTTP server with safe defaults. */
export function httpConfig(dataDir: string, overrides: Partial<ServerConfig> = {}): ServerConfig {
  const config = {
    ...loadConfig(["--transport", "http", "--data-dir", dataDir]),
    host: "127.0.0.1",
    port: 0,
    authToken: "test-secret-token",
    ...overrides,
  };
  ensureDataDirs(config);
  return config;
}

export function has(bin: string): boolean {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "ignore" });
}

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
