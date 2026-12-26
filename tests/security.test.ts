import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { childEnv } from "../src/childEnv.js";
import { assertSafeToServe } from "../src/config.js";
import { resolveCloneUrl } from "../src/git.js";
import { fetchPublic, isPublicAddress } from "../src/net.js";
import { cleanUp } from "../src/server/agents.js";
import { createAppContext } from "../src/server/createMcpServer.js";
import { startHttpServer } from "../src/transports/http.js";
import { git, httpConfig, tempDir } from "./helpers.js";

let tmp: string;
beforeEach(() => {
  tmp = tempDir("video-security");
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sha256 = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");

async function connect(port: number, key: string): Promise<Client> {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    })
  );
  return client;
}

describe("network access", () => {
  it("accepts only public addresses", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
      "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::"]) {
      expect(isPublicAddress(a), a).toBe(false);
    }
    for (const a of ["1.1.1.1", "140.82.112.3", "2606:4700:4700::1111"]) expect(isPublicAddress(a), a).toBe(true);
  });

  it("refuses private URLs in every form", async () => {
    for (const url of ["http://127.0.0.1/", "http://2130706433/", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
      "http://localhost/", "http://service.internal/", "http://169.254.169.254/latest", "file:///etc/passwd"]) {
      await expect(fetchPublic(url, { timeoutMs: 2000 }), url).rejects.toThrow(/not a public address|Only http/);
    }
  });

  it("follows redirects when private addresses are allowed", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/a") res.writeHead(302, { location: "/b" }).end();
      else res.end("ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const res = await fetchPublic(`http://127.0.0.1:${port}/a`, { timeoutMs: 2000, allowPrivate: true });
    let body = "";
    for await (const chunk of res) body += chunk;
    expect(body).toBe("ok");
    server.close();
  });
});

describe("repositories", () => {
  it("accepts only GitHub over HTTP", () => {
    const config = httpConfig(tmp);
    expect(resolveCloneUrl(config, "acme/app").cloneUrl).toBe("https://github.com/acme/app.git");
    expect(resolveCloneUrl(config, "https://user:pw@github.com/acme/app.git").cloneUrl).toBe("https://github.com/acme/app.git");
    for (const source of [tmp, `file://${tmp}`, "ext::sh -c id", "--upload-pack=id", "-x/y", "https://evil.example/a/b", "git@github.com:a/b"]) {
      expect(() => resolveCloneUrl(config, source), source).toThrow(/Repository must be/);
    }
  });

  it("never writes the token to disk or a command line", async () => {
    // A stand-in for git that records how it was called.
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "git"),
      `#!/bin/sh\ncase "$*" in *clone*) for last; do :; done; mkdir -p "$last"; echo "$*" > "${tmp}/args"; env > "${tmp}/env";; esac\n`,
      { mode: 0o755 }
    );
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath}`;
    try {
      const ctx = createAppContext(httpConfig(path.join(tmp, "data")));
      await ctx.workspaces.createRepoWorkspace({ repoUrl: "acme/private", githubToken: "tok-SECRET", workspaceId: "w1" });
    } finally {
      process.env.PATH = oldPath;
    }
    expect(fs.readFileSync(path.join(tmp, "args"), "utf8")).toMatch(/ -- https:\/\/github\.com\/acme\/private\.git /);
    const header = Buffer.from("x-access-token:tok-SECRET").toString("base64");
    expect(fs.readFileSync(path.join(tmp, "env"), "utf8")).toContain(header);
    for (const file of fs.readdirSync(path.join(tmp, "data"), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const text = fs.readFileSync(path.join(file.parentPath, file.name), "utf8");
      expect(text.includes("tok-SECRET") || text.includes(header), file.name).toBe(false);
    }
    expect(fs.readFileSync(path.join(tmp, "args"), "utf8")).not.toMatch(/SECRET/);
  });

  it("does not follow links that a repository contains", async () => {
    fs.writeFileSync(path.join(tmp, "server-secret"), "TOP SECRET");
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo);
    fs.symlinkSync(path.join(tmp, "server-secret"), path.join(repo, "README.md"));
    fs.symlinkSync(tmp, path.join(repo, "outside"));
    git(repo, "init", "-q");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "x");
    const ctx = createAppContext(httpConfig(path.join(tmp, "data"), { allowLocalSources: true }));
    const ws = await ctx.workspaces.createRepoWorkspace({ repoUrl: repo });
    expect(JSON.stringify(ws)).not.toContain("TOP SECRET");
    expect(ctx.workspaces.readFile(ws.id, "repo/README.md").content).not.toContain("TOP SECRET");
    expect(() => ctx.workspaces.writeFile(ws.id, "repo/outside/new.txt", "x")).toThrow();
    expect(fs.existsSync(path.join(tmp, "new.txt"))).toBe(false);
  });
});

describe("workspaces", () => {
  it("deletes only the named workspace", async () => {
    const { workspaces } = createAppContext(httpConfig(tmp));
    await workspaces.createAssetWorkspace({ brief: { title: "a" }, workspaceId: "one" });
    await workspaces.createAssetWorkspace({ brief: { title: "b" }, workspaceId: "two" });
    for (const id of [".", "..", "", "./one", "one/..", "one/video"]) {
      expect(() => workspaces.deleteWorkspace(id), id).toThrow(/Invalid id/);
    }
    expect(workspaces.listWorkspaces()).toHaveLength(2);
    expect(workspaces.deleteWorkspace("one")).toBe(true);
    expect(workspaces.listWorkspaces().map((w) => w.id)).toEqual(["two"]);
  });

  it("does not write or read through a link that leaves the workspace", async () => {
    const { workspaces } = createAppContext(httpConfig(path.join(tmp, "data")));
    const ws = await workspaces.createAssetWorkspace({ brief: { title: "a" } });
    fs.mkdirSync(path.join(tmp, "outside"));
    fs.symlinkSync(path.join(tmp, "outside"), path.join(ws.videoDir, "link"));
    fs.symlinkSync(path.join(tmp, "outside", "missing.txt"), path.join(ws.videoDir, "dangling.txt"));
    expect(() => workspaces.writeFile(ws.id, "video/link/new.txt", "x")).toThrow(/Symlink escapes/);
    expect(() => workspaces.writeFile(ws.id, "video/link/deep/new.txt", "x")).toThrow(/Symlink escapes/);
    expect(() => workspaces.writeFile(ws.id, "video/dangling.txt", "x")).toThrow(/Broken link/);
    expect(fs.readdirSync(path.join(tmp, "outside"))).toEqual([]);
  });

  it("ignores locations written into manifest.json", async () => {
    const { workspaces } = createAppContext(httpConfig(tmp));
    const ws = await workspaces.createAssetWorkspace({ brief: { title: "a" } });
    workspaces.writeFile(ws.id, "manifest.json", JSON.stringify({ ...ws, rootDir: "/etc", videoDir: "/etc" }));
    expect(workspaces.getWorkspace(ws.id).rootDir).toBe(ws.rootDir);
    expect(() => workspaces.readFile(ws.id, "passwd")).toThrow(/not found/);
  });

  it("keeps references out of assets", async () => {
    const { workspaces } = createAppContext(httpConfig(tmp));
    const ws = await workspaces.createAssetWorkspace({ brief: { title: "a" } });
    const asset = await workspaces.stageAsset(ws.id, { name: "style.svg", textContent: "<svg/>", role: "reference" });
    expect(asset.relativePath).toBe("references/style.svg");
    expect(fs.readdirSync(ws.assetsDir)).toEqual([]);
  });

  it("removes old workspaces, then the oldest while over the size cap", async () => {
    const config = httpConfig(tmp, { retentionMs: 3_600_000 });
    const ctx = createAppContext(config);
    for (const id of ["w-old", "w-mid", "w-new"]) {
      await ctx.workspaces.createAssetWorkspace({ brief: { title: id }, workspaceId: id });
      ctx.workspaces.writeFile(id, "video/data.txt", "x".repeat(40_000));
    }
    const age = (id: string, minutes: number): void => {
      const t = new Date(Date.now() - minutes * 60_000);
      fs.utimesSync(path.join(config.workspacesDir, id, "manifest.json"), t, t);
    };
    age("w-old", 120);
    age("w-mid", 30);
    expect(cleanUp(ctx)).toBe(1);
    expect(ctx.workspaces.listWorkspaces().map((w) => w.id).sort()).toEqual(["w-mid", "w-new"]);
    config.maxDataBytes = 60_000;
    expect(cleanUp(ctx)).toBe(1);
    expect(ctx.workspaces.listWorkspaces().map((w) => w.id)).toEqual(["w-new"]);
    expect(() => ctx.workspaces.writeFile("w-new", "video/more.txt", "x".repeat(40_000))).toThrow(/Storage limit/);
  });
});

describe("server access", () => {
  it("refuses to serve HTTP without a key, or a shell shared between agents", async () => {
    const open = httpConfig(tmp, { authToken: undefined });
    expect(() => assertSafeToServe(open)).toThrow(/authentication/);
    await expect(startHttpServer(createAppContext(open))).rejects.toThrow(/authentication/);
    expect(() => assertSafeToServe({ ...open, authToken: "short" })).toThrow(/16 characters/);
    expect(() => assertSafeToServe({ ...open, keysFile: "x", allowUnsafeTools: true })).toThrow(/ALLOW_UNSAFE_TOOLS/);
  });

  it("passes no server secrets to child processes", () => {
    const secrets = ["MCP_AUTH_TOKEN", "GITHUB_TOKEN", "S3_SECRET_ACCESS_KEY", "SOME_FUTURE_API_KEY"];
    for (const name of secrets) process.env[name] = "leak-me";
    try {
      expect(JSON.stringify(childEnv(httpConfig(tmp)))).not.toContain("leak-me");
    } finally {
      for (const name of secrets) delete process.env[name];
    }
  });

  it("turns off shell, skill installs and command engines by default", async () => {
    const handle = await startHttpServer(createAppContext(httpConfig(tmp)));
    const client = await connect(handle.port, "test-secret-token");
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const name of ["run_workspace_command", "install_skill", "remove_skill"]) expect(names).not.toContain(name);
    const ws = await client.callTool({ name: "create_asset_workspace", arguments: { title: "x" } });
    const { id } = JSON.parse((ws.content as Array<{ text: string }>)[0].text);
    for (const args of [{ engine: "custom", customCommand: "id" }, { engine: "ffmpeg", extraArgs: ["-i", "/etc/passwd"] }]) {
      const result = await client.callTool({ name: "start_render_job", arguments: { workspaceId: id, ...args } }).catch(() => ({ isError: true }));
      expect(result.isError).toBe(true);
    }
    await client.close();
    await handle.close();
  });

  it("gives each agent its own files, jobs and sessions", async () => {
    const keysFile = path.join(tmp, "keys");
    fs.writeFileSync(keysFile, `# agents\nagent-01 ${sha256("key-for-agent-one")}\nagent-02 ${sha256("key-for-agent-two")}\n`);
    const config = httpConfig(path.join(tmp, "data"), { authToken: undefined, keysFile });
    const handle = await startHttpServer(createAppContext(config));
    const one = await connect(handle.port, "key-for-agent-one");
    const two = await connect(handle.port, "key-for-agent-two");
    await one.callTool({ name: "create_asset_workspace", arguments: { title: "private", workspaceId: "mine" } });

    const list = await two.callTool({ name: "list_workspaces", arguments: {} });
    expect(JSON.parse((list.content as Array<{ text: string }>)[0].text).count).toBe(0);
    for (const name of ["get_workspace_info", "list_workspace_files"]) {
      expect((await two.callTool({ name, arguments: { workspaceId: "mine" } })).isError).toBe(true);
    }
    const base = `http://127.0.0.1:${handle.port}`;
    const put = (key: string): Promise<Response> =>
      fetch(`${base}/v1/workspaces/mine/files/logo.svg`, { method: "PUT", body: "<svg/>", headers: { Authorization: `Bearer ${key}` } });
    expect((await put("key-for-agent-two")).status).toBe(400);
    expect((await put("wrong")).status).toBe(401);
    expect((await put("key-for-agent-one")).status).toBe(201);

    // Another agent's session id is useless without that agent's key.
    const sessionId = (one.transport as StreamableHTTPClientTransport).sessionId!;
    const stolen = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { Authorization: "Bearer key-for-agent-two", "mcp-session-id": sessionId, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(stolen.status).toBe(400);

    // Removing a key takes effect without a restart.
    fs.writeFileSync(keysFile, `agent-01 ${sha256("key-for-agent-one")}\n`);
    expect((await put("key-for-agent-two")).status).toBe(401);
    await one.close();
    await two.close();
    await handle.close();
  });
});
