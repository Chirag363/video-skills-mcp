import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import { childEnv } from "./childEnv.js";
import { ServerConfig } from "./config.js";

const execFileAsync = promisify(execFile);
const GITHUB = "https://github.com/";

/**
 * Turns `owner/repo`, a GitHub URL or (stdio only) another source into a clone URL.
 * Over HTTP only GitHub is accepted: local paths, file:// and ext:: would reach into the server.
 */
export function resolveCloneUrl(config: ServerConfig, input: string): { displayUrl: string; cloneUrl: string } {
  const source = input.trim();
  if (config.allowLocalSources && (fs.existsSync(source) || source.startsWith("file://"))) {
    return { displayUrl: source, cloneUrl: source };
  }
  const match = source.match(
    /^(?:https:\/\/(?:[^/@]+@)?github\.com\/)?([a-zA-Z0-9][a-zA-Z0-9-]*)\/([a-zA-Z0-9_.-]+?)(?:\.git)?\/?$/i
  );
  if (match) {
    const url = `${GITHUB}${match[1]}/${match[2]}`;
    return { displayUrl: url, cloneUrl: `${url}.git` };
  }
  if (config.allowLocalSources && /^https:\/\//i.test(source)) {
    return { displayUrl: source.replace(/\/\/[^/@]+@/, "//"), cloneUrl: source };
  }
  throw new Error('Repository must be "owner/repo" or a https://github.com/ URL.');
}

/** Shallow clone. The token goes in a one-off request header, so it is never written to disk or to a command line. */
export async function cloneRepo(
  config: ServerConfig,
  cloneUrl: string,
  target: string,
  options: { ref?: string; token?: string } = {}
): Promise<void> {
  const auth = options.token ? Buffer.from(`x-access-token:${options.token}`).toString("base64") : undefined;
  const useToken = auth && cloneUrl.startsWith(GITHUB);
  // Links are checked out as plain files, so a repository cannot point at files on the server.
  const args = ["-c", "core.symlinks=false", "clone", "--depth", "1", "--single-branch"];
  if (options.ref) args.push(`--branch=${options.ref}`);
  args.push("--", cloneUrl, target);
  try {
    await execFileAsync("git", args, {
      timeout: config.commandTimeoutMs,
      env: childEnv(config, {
        GIT_TERMINAL_PROMPT: "0",
        GIT_ALLOW_PROTOCOL: config.allowLocalSources ? "https:file" : "https",
        ...(useToken
          ? {
              GIT_CONFIG_COUNT: "1",
              GIT_CONFIG_KEY_0: `http.${GITHUB}.extraheader`,
              GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}`,
            }
          : {}),
      }),
    });
  } catch (err) {
    let message = err instanceof Error ? err.message : String(err);
    for (const secret of [options.token, auth]) if (secret) message = message.replaceAll(secret, "***");
    throw new Error(message.replace(/\/\/[^/@\s]+@/g, "//"));
  }
}
