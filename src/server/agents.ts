import crypto from "node:crypto";
import fs from "node:fs";
import { configForAgent, ensureDataDirs, ServerConfig } from "../config.js";
import { createSlots } from "../render/runner.js";
import { folderSize } from "../workspaces/manager.js";
import { AppContext, createAppContext } from "./createMcpServer.js";

const sha256 = (value: string): Buffer => crypto.createHash("sha256").update(value).digest();

/**
 * Finds the workspaces and jobs that belong to a bearer key.
 * With MCP_KEYS_FILE every agent has its own; skills and render slots are shared.
 */
export class Agents {
  private readonly contexts = new Map<string, AppContext>();
  private readonly slots: ReturnType<typeof createSlots>;
  private keys: Array<{ agent: string; hash: Buffer }> = [];
  private keysStamp = "";

  constructor(
    private readonly config: ServerConfig,
    private readonly base: AppContext
  ) {
    this.slots = createSlots(config);
    if (config.keysFile) {
      this.loadKeys();
      for (const { agent } of this.keys) this.contextFor(agent);
    } else {
      this.contexts.set("", base);
    }
  }

  public all(): AppContext[] {
    return [...this.contexts.values()];
  }

  public identify(authorization: string | undefined): AppContext | undefined {
    const key = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
    if (!key) return undefined;
    const hash = sha256(key);
    if (this.config.authToken && crypto.timingSafeEqual(hash, sha256(this.config.authToken)) && !this.config.keysFile) {
      return this.contexts.get("");
    }
    this.loadKeys();
    let found: string | undefined;
    for (const entry of this.keys) if (crypto.timingSafeEqual(entry.hash, hash)) found = entry.agent;
    return found === undefined ? undefined : this.contextFor(found);
  }

  private contextFor(agent: string): AppContext {
    let ctx = this.contexts.get(agent);
    if (!ctx) {
      const config = configForAgent(this.config, agent);
      ensureDataDirs(config);
      ctx = createAppContext(config, this.base.registry, this.slots);
      this.contexts.set(agent, ctx);
    }
    return ctx;
  }

  /** Reads `<agent> <sha256 of key>` lines again when the file changes, so adding a key needs no restart. */
  private loadKeys(): void {
    const file = this.config.keysFile;
    if (!file) return;
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    const stamp = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : "missing";
    if (stamp === this.keysStamp) return;
    this.keysStamp = stamp;
    this.keys = (stat ? fs.readFileSync(file, "utf8") : "").split("\n").flatMap((line) => {
      const match = /^\s*([a-z0-9][a-z0-9-]{0,31})\s+([0-9a-f]{64})\s*$/.exec(line);
      return match ? [{ agent: match[1], hash: Buffer.from(match[2], "hex") }] : [];
    });
  }
}

/** Deletes workspaces and renders past the retention time, then the oldest ones while over the size cap. */
export function cleanUp(ctx: AppContext, now = Date.now()): number {
  const { config, workspaces, renderJobs } = ctx;
  if (!config.retentionMs) return 0;
  const items = [
    ...workspaces.listWorkspaces().map((w) => ({
      time: workspaces.lastUsed(w.id),
      remove: () => !renderJobs.isWorkspaceBusy(w.id) && workspaces.deleteWorkspace(w.id),
    })),
    ...renderJobs.listJobs().map((j) => ({
      time: Date.parse(j.completedAt ?? j.createdAt),
      remove: () => renderJobs.deleteJob(j.id),
    })),
  ].sort((a, b) => a.time - b.time);

  let removed = 0;
  for (const item of items) {
    const expired = now - item.time > config.retentionMs;
    if (!expired && folderSize(config.workspacesDir) + folderSize(config.rendersDir) <= config.maxDataBytes) break;
    if (item.remove()) removed++;
  }
  return removed;
}
