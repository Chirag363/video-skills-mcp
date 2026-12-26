import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureDataDirs, loadConfig, ServerConfig } from "../src/config.js";
import { parseSkillMd } from "../src/skills/parser.js";
import { SkillRegistry } from "../src/skills/registry.js";

describe("Skill parser & dynamic SkillRegistry", () => {
  let tmpDir: string;
  let config: ServerConfig;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-skills-test-"));
    config = loadConfig(["--data-dir", tmpDir]);
    ensureDataDirs(config);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exposes all 11 curated video skills plus awesome-agent-video-skills in catalog", () => {
    const registry = new SkillRegistry(config);
    const catalog = registry.listCatalog();
    const ids = catalog.map((c) => c.id);

    expect(ids).toContain("mascot-launch-video");
    expect(ids).toContain("motionboard");
    expect(ids).toContain("hyperframes-video-shotcraft");
    expect(ids).toContain("make-awesome-video");
    expect(ids).toContain("hyperframes");
    expect(ids).toContain("brand-motion-design");
    expect(ids).toContain("video-shotcraft");
    expect(ids).toContain("motion-tools-and-skills");
    expect(ids).toContain("remotion");
    expect(ids).toContain("openmontage");
    expect(ids).toContain("website-to-video");
    expect(ids).toContain("awesome-agent-video-skills");

    const hfFiltered = registry.listCatalog("hyperframes");
    expect(hfFiltered.length).toBeGreaterThanOrEqual(2);
  });

  it("parses SKILL.md YAML frontmatter and infers rendering engine", () => {
    const parsed = parseSkillMd(
      `---
name: kinetic-launch
description: High-energy launch film using HyperFrames HTML timelines
---

# Kinetic Launch

Build an HTML scene and run \`npx hyperframes render\`.
`,
      "fallback"
    );

    expect(parsed.name).toBe("kinetic-launch");
    expect(parsed.description).toContain("HyperFrames");
    expect(parsed.engineHint).toBe("hyperframes");
  });

  it("dynamically installs a skill from a local directory, reads supporting files, and guards against traversal", async () => {
    const mockSkillSrc = path.join(tmpDir, "source-skill");
    fs.mkdirSync(path.join(mockSkillSrc, "recipes"), { recursive: true });
    fs.writeFileSync(
      path.join(mockSkillSrc, "SKILL.md"),
      `---
name: custom-launch-style
description: Custom motion design style for product intros
---
# Custom Launch Style
Use Playwright + GSAP timelines to render MP4.
`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(mockSkillSrc, "recipes", "hero-shot.md"),
      "# Hero Shot Recipe\nZoom from 0.92 to 1.0 over 1.2s.",
      "utf8"
    );

    const registry = new SkillRegistry(config);
    const result = await registry.installSkill({ source: mockSkillSrc });

    expect(result.methodUsed).toBe("local-copy");
    expect(result.installed).toHaveLength(1);
    expect(result.installed[0].name).toBe("custom-launch-style");
    expect(result.installed[0].engineHint).toBe("html-playwright");

    const loaded = registry.getSkillInstructions("custom-launch-style");
    expect(loaded.content).toContain("Custom Launch Style");
    expect(loaded.files).toContain("recipes/hero-shot.md");

    const recipe = registry.readSkillFile("custom-launch-style", "recipes/hero-shot.md");
    expect(recipe.content).toContain("Hero Shot Recipe");

    expect(() =>
      registry.readSkillFile("custom-launch-style", "../../etc/passwd")
    ).toThrow(/Path traversal/);

    expect(registry.removeSkill("custom-launch-style")).toBe(true);
    expect(registry.listInstalled()).toHaveLength(0);
  });
});
