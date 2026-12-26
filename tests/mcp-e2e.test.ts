import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ensureDataDirs, loadConfig } from "../src/config.js";
import { createAppContext } from "../src/server/createMcpServer.js";
import { HttpServerHandle, startHttpServer } from "../src/transports/http.js";

describe("MCP End-to-End over Streamable HTTP", () => {
  let tmpDir: string;
  let httpHandle: HttpServerHandle;
  let client: Client;
  const authToken = "test-secret-token";

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-mcp-e2e-"));
    const config = loadConfig(["--transport", "http", "--port", "0", "--data-dir", tmpDir]);
    config.port = 0; // Ephemeral port
    config.host = "127.0.0.1";
    config.authToken = authToken;
    config.allowUnsafeTools = true;
    config.allowSkillInstall = true;
    config.allowLocalSources = true;
    ensureDataDirs(config);

    const ctx = createAppContext(config);
    httpHandle = await startHttpServer(ctx);
    config.publicBaseUrl = `http://127.0.0.1:${httpHandle.port}`;

    client = new Client({ name: "test-harness-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${httpHandle.port}/mcp`),
      {
        requestInit: {
          headers: { Authorization: `Bearer ${authToken}` },
        },
      }
    );
    await client.connect(transport);
  });

  afterEach(async () => {
    await client.close().catch(() => {});
    await httpHandle.close().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces Bearer auth on /mcp and serves /health", async () => {
    const unauth = await fetch(`http://127.0.0.1:${httpHandle.port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);

    const healthRes = await fetch(`http://127.0.0.1:${httpHandle.port}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; name: string };
    expect(health.status).toBe("ok");
    expect(health.name).toBe("video-skills-mcp");
  });

  it("registers all expected MCP tools, resources, and prompts", async () => {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);

    expect(names).toContain("list_skill_catalog");
    expect(names).toContain("install_skill");
    expect(names).toContain("get_skill_instructions");
    expect(names).toContain("create_asset_workspace");
    expect(names).toContain("create_repo_workspace");
    expect(names).toContain("scaffold_video_project");
    expect(names).toContain("start_render_job");
    expect(names).toContain("get_render_job");
    expect(names).toContain("inspect_video_frames");

    const prompts = await client.listPrompts();
    const promptNames = prompts.prompts.map((p) => p.name);
    expect(promptNames).toContain("create_conversational_video");
    expect(promptNames).toContain("create_repo_launch_video");

    const resources = await client.listResources();
    const uris = resources.resources.map((r) => r.uri);
    expect(uris).toContain("videoskills://catalog");
    expect(uris).toContain("videoskills://skills");
  });

  it("runs a full Case 1 flow: install skill -> workspace -> scaffold -> render -> HTTP download & preview", async () => {
    // 1. Install a dynamic local skill
    const localSkillDir = path.join(tmpDir, "shotcraft-demo");
    fs.mkdirSync(localSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(localSkillDir, "SKILL.md"),
      "---\nname: shotcraft-demo\ndescription: Shotcraft test skill\n---\n# Shotcraft\n",
      "utf8"
    );

    const installRes = await client.callTool({
      name: "install_skill",
      arguments: { source: localSkillDir },
    });
    expect(installRes.isError).toBeFalsy();

    // 2. Create Case 1 asset workspace
    const wsRes = await client.callTool({
      name: "create_asset_workspace",
      arguments: {
        title: "Nova Launch",
        tagline: "Built via MCP",
        skills: ["shotcraft-demo"],
        assets: [
          { name: "badge.svg", textContent: "<svg><rect width='10' height='10'/></svg>" },
        ],
      },
    });
    expect(wsRes.isError).toBeFalsy();
    const ws = JSON.parse((wsRes.content as Array<{ text: string }>)[0].text);
    expect(ws.mode).toBe("assets");

    // 3. Scaffold html-playwright project
    const scafRes = await client.callTool({
      name: "scaffold_video_project",
      arguments: {
        workspaceId: ws.id,
        engine: "html-playwright",
        durationSec: 4,
      },
    });
    expect(scafRes.isError).toBeFalsy();
    const scaf = JSON.parse((scafRes.content as Array<{ text: string }>)[0].text);
    expect(scaf.createdFiles).toContain("video/index.html");

    // 4. Execute a render job (using custom command writing deterministic bytes to $OUTPUT_VIDEO_PATH)
    const renderRes = await client.callTool({
      name: "start_render_job",
      arguments: {
        workspaceId: ws.id,
        engine: "custom",
        customCommand: `node -e 'const fs=require("fs"); fs.writeFileSync(process.env.OUTPUT_VIDEO_PATH, Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex")); console.log("rendered!");'`,
        waitMs: 5000,
      },
    });
    expect(renderRes.isError).toBeFalsy();
    const job = JSON.parse((renderRes.content as Array<{ text: string }>)[0].text);
    expect(job.status).toBe("completed");
    expect(job.downloadUrl).toContain(`/media/${job.id}/video.mp4?token=`);
    expect(job.previewUrl).toContain(`/preview/${job.id}?token=`);

    // 5. Verify HTTP Range streaming download & preview page
    const mediaRes = await fetch(job.downloadUrl, {
      headers: { Range: "bytes=0-7" },
    });
    expect(mediaRes.status).toBe(206);
    expect(mediaRes.headers.get("content-range")).toBe("bytes 0-7/24");

    // Without token should be forbidden
    const forbiddenRes = await fetch(job.downloadUrl.split("?")[0]);
    expect(forbiddenRes.status).toBe(403);

    const previewRes = await fetch(job.previewUrl);
    expect(previewRes.status).toBe(200);
    const html = await previewRes.text();
    expect(html).toContain("<video");
    expect(html).toContain(job.id);
  });

  it("runs a Case 2 flow over MCP: hydrates a git repo without local clone and reads extracted assets", async () => {
    const { execFileSync } = await import("node:child_process");
    const sampleRepo = path.join(tmpDir, "remote-harness-repo");
    fs.mkdirSync(path.join(sampleRepo, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(sampleRepo, "package.json"),
      JSON.stringify({ name: "hyper-cli", description: "Fast AI CLI", dependencies: { vite: "^6.0.0" } })
    );
    fs.writeFileSync(path.join(sampleRepo, "README.md"), "# Hyper CLI\nInstant agent workflows.\n");
    fs.writeFileSync(
      path.join(sampleRepo, "assets/mascot.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>`
    );
    execFileSync("git", ["init", "-b", "main"], { cwd: sampleRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "ci@example.com"], { cwd: sampleRepo });
    execFileSync("git", ["config", "user.name", "CI"], { cwd: sampleRepo });
    execFileSync("git", ["add", "."], { cwd: sampleRepo });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: sampleRepo, stdio: "ignore" });

    const repoWsRes = await client.callTool({
      name: "create_repo_workspace",
      arguments: {
        repoUrl: sampleRepo,
        ref: "main",
      },
    });
    expect(repoWsRes.isError).toBeFalsy();
    const manifest = JSON.parse((repoWsRes.content as Array<{ text: string }>)[0].text);
    expect(manifest.mode).toBe("github-repo");
    expect(manifest.brief.title).toBe("hyper-cli");
    expect(manifest.assets.some((a: { name: string }) => a.name.includes("mascot.svg"))).toBe(true);

    // Read workspace manifest via MCP Resource
    const res = await client.readResource({
      uri: `videoskills://workspaces/${manifest.id}/manifest`,
    });
    expect((res.contents[0] as { text: string }).text).toContain("hyper-cli");
  });
});

describe("MCP End-to-End over stdio", () => {
  it("connects via StdioClientTransport and lists tools cleanly", async () => {
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-mcp-stdio-"));
    const distEntry = path.resolve(process.cwd(), "dist/index.js");

    const stdioClient = new Client({ name: "stdio-test-client", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [distEntry, "--transport", "stdio", "--data-dir", tmpDir],
      stderr: "pipe",
    });

    try {
      await stdioClient.connect(transport);
      const tools = await stdioClient.listTools();
      expect(tools.tools.length).toBeGreaterThanOrEqual(20);
      expect(tools.tools.some((t) => t.name === "create_repo_workspace")).toBe(true);
      expect(tools.tools.some((t) => t.name === "create_asset_workspace")).toBe(true);
    } finally {
      await stdioClient.close().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
