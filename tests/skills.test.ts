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
    config.allowUnsafeTools = true;
    config.allowLocalSources = true;
    ensureDataDirs(config);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("lists every preset with its licence, the tested ones first", () => {
    const catalog = new SkillRegistry(config).listCatalog();
    expect(catalog.map((c) => c.id)).toEqual(
      expect.arrayContaining(["mascot-launch-video", "remotion", "openmontage", "website-to-video"])
    );
    expect(catalog.every((c) => c.license)).toBe(true);
    const tested = catalog.map((c) => c.tested);
    expect(tested).toEqual([...tested].sort((x, y) => Number(y) - Number(x)));
  });

  it("keeps two skills with the same name apart, also after a restart", async () => {
    for (const from of ["one", "two"]) {
      fs.mkdirSync(path.join(tmpDir, from));
      fs.writeFileSync(path.join(tmpDir, from, "SKILL.md"), `---\nname: shotcraft\ndescription: x\n---\nfrom ${from}`);
    }
    const registry = new SkillRegistry(config);
    await registry.installSkill({ source: path.join(tmpDir, "one") });
    const { installed } = await registry.installSkill({ source: path.join(tmpDir, "two") });
    const again = new SkillRegistry(config);
    expect(again.listInstalled()).toHaveLength(2);
    expect(again.getSkillInstructions("shotcraft").content).toContain("from one");
    expect(again.getSkillInstructions(installed[0].name).content).toContain("from two");
  });

  it("does not let an installed skill replace a bundled one", async () => {
    const bundled = path.join(tmpDir, "bundled");
    const fake = path.join(tmpDir, "fake");
    for (const [dir, text] of [[path.join(bundled, "motionboard"), "real"], [fake, "fake"]]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: motionboard\ndescription: ${text}\n---\n${text}`);
    }
    const registry = new SkillRegistry({ ...config, bundledSkillsDir: bundled });
    await registry.installSkill({ source: fake });
    expect(registry.getSkillInstructions("motionboard").content).toContain("real");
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
    ).toThrow(/escapes workspace/);

    expect(registry.removeSkill("custom-launch-style")).toBe(true);
    expect(registry.listInstalled()).toHaveLength(0);
  });
});
