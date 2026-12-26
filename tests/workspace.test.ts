import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureDataDirs, loadConfig, ServerConfig } from "../src/config.js";
import { SkillRegistry } from "../src/skills/registry.js";
import { WorkspaceManager } from "../src/workspaces/manager.js";

describe("WorkspaceManager (Case 1 Asset Mode & Case 2 GitHub Repo Hydration)", () => {
  let tmpDir: string;
  let config: ServerConfig;
  let registry: SkillRegistry;
  let manager: WorkspaceManager;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-ws-test-"));
    config = loadConfig(["--data-dir", tmpDir]);
    config.allowUnsafeTools = true;
    config.allowLocalSources = true;
    ensureDataDirs(config);
    registry = new SkillRegistry(config);
    manager = new WorkspaceManager(config, registry);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("Case 1: creates a repo-less asset workspace, stages assets, attaches skills, and guards file ops", async () => {
    // Install a local skill first
    const skillSrc = path.join(tmpDir, "demo-skill");
    fs.mkdirSync(skillSrc, { recursive: true });
    fs.writeFileSync(
      path.join(skillSrc, "SKILL.md"),
      "---\nname: demo-motion\ndescription: Demo motion skill\n---\n# Demo\n",
      "utf8"
    );
    await registry.installSkill({ source: skillSrc });

    const ws = await manager.createAssetWorkspace({
      brief: {
        title: "Pulse AI",
        tagline: "Ship launch videos from chat",
        aspectRatio: "16:9",
        targetDurationSec: 12,
        brand: { primaryColor: "#4f46e5", backgroundColor: "#09090b" },
      },
      assets: [
        {
          name: "logo.svg",
          textContent: `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="28" fill="#4f46e5"/></svg>`,
        },
        {
          name: "pixel.png",
          base64:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
        },
      ],
      skills: ["demo-motion"],
    });

    expect(ws.mode).toBe("assets");
    expect(ws.assets).toHaveLength(2);
    expect(ws.attachedSkills).toContain("demo-motion");
    expect(fs.existsSync(path.join(ws.rootDir, ".agents/skills/demo-motion/SKILL.md"))).toBe(true);

    // File write / edit / read inside video/
    manager.writeFile(ws.id, "video/scene.html", "<h1>Hello World</h1>");
    const edited = manager.editFile(ws.id, "video/scene.html", "World", "Pulse AI");
    expect(edited.replacements).toBe(1);

    const read = manager.readFile(ws.id, "video/scene.html");
    expect(read.content).toBe("<h1>Hello Pulse AI</h1>");

    // Path traversal blocked
    expect(() => manager.readFile(ws.id, "../../etc/passwd")).toThrow(/escapes workspace/);
    expect(() => manager.writeFile(ws.id, "../escape.txt", "nope")).toThrow(/escapes workspace/);
  });

  it("Case 2: hydrates a git repository, extracts README/package/brand colors/assets, and auto-stages logos", async () => {
    // Build a realistic sample git repo on disk
    const sampleRepo = path.join(tmpDir, "sample-product-repo");
    fs.mkdirSync(path.join(sampleRepo, "public/images"), { recursive: true });
    fs.mkdirSync(path.join(sampleRepo, "src"), { recursive: true });

    fs.writeFileSync(
      path.join(sampleRepo, "package.json"),
      JSON.stringify(
        {
          name: "orbit-db",
          description: "Zero-latency edge database for AI agents",
          homepage: "https://orbitdb.example.com",
          dependencies: { react: "^19.0.0", tailwindcss: "^4.0.0" },
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(sampleRepo, "README.md"),
      "# OrbitDB\n\nSub-millisecond serverless Postgres for autonomous agents.\n"
    );
    fs.writeFileSync(
      path.join(sampleRepo, "src/theme.css"),
      ":root { --brand: #10b981; --accent: #0ea5e9; --surface: #0b1120; }\n"
    );
    fs.writeFileSync(
      path.join(sampleRepo, "public/images/brand-logo.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#10b981"/></svg>`
    );

    execFileSync("git", ["init", "-b", "main"], { cwd: sampleRepo, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: sampleRepo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: sampleRepo });
    execFileSync("git", ["add", "."], { cwd: sampleRepo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: sampleRepo, stdio: "ignore" });

    const ws = await manager.createRepoWorkspace({
      repoUrl: sampleRepo,
      ref: "main",
      briefOverrides: { tagline: "Edge speed. Zero ops." },
    });

    expect(ws.mode).toBe("github-repo");
    expect(ws.brief.title).toBe("orbit-db");
    expect(ws.brief.tagline).toBe("Edge speed. Zero ops.");
    expect(ws.brief.websiteUrl).toBe("https://orbitdb.example.com");
    expect(ws.repoAnalysis?.detectedFrameworks).toContain("React");
    expect(ws.repoAnalysis?.detectedFrameworks).toContain("Tailwind CSS");
    expect(ws.repoAnalysis?.detectedColors).toContain("#10b981");
    expect(ws.repoAnalysis?.detectedAssets.some((a) => a.relativePath.includes("brand-logo.svg"))).toBe(true);
    expect(ws.assets.some((a) => a.source === "repo" && a.name.includes("brand-logo.svg"))).toBe(true);
    expect(ws.repoAnalysis?.commitSha).toBeTruthy();

    // Model can inspect cloned repo files while authoring inside parallel video/ dir
    const readme = manager.readFile(ws.id, "repo/README.md");
    expect(readme.content).toContain("OrbitDB");
    const files = manager.listFiles(ws.id, "repo");
    expect(files).toContain("repo/public/images/brand-logo.svg");
  });
});
