// Prepares the preinstalled skills at image build time: node vendor-skills.mjs <output folder>
// Sources are pinned by commit and their files are not changed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MOTIONBOARD = ["https://github.com/krisyangdev/motionboard.git", "c9bbe62473529adf0c346b231f41a233806c04d6"];
const HYPERFRAMES = ["https://github.com/heygen-com/hyperframes.git", "30806d666b93734daab4a5ac79a551edf768ef13"];

const out = path.resolve(process.argv[2]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-skills-"));
const run = (cmd, args, cwd = tmp) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });

function checkout([url, commit], folder, paths) {
  const dir = path.join(tmp, folder);
  fs.mkdirSync(dir);
  run("git", ["init", "-q"], dir);
  run("git", ["remote", "add", "origin", url], dir);
  run("git", ["sparse-checkout", "set", "--no-cone", ...paths], dir);
  run("git", ["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", commit], dir);
  run("git", ["checkout", "-q", "FETCH_HEAD"], dir);
  return dir;
}

const copy = (from, to) => fs.cpSync(from, to, { recursive: true });

// HyperFrames
const hyperframes = checkout(HYPERFRAMES, "hyperframes", ["/skills/hyperframes/", "/skills/hyperframes-cli/", "/LICENSE"]);
for (const name of ["hyperframes", "hyperframes-cli"]) {
  copy(path.join(hyperframes, "skills", name), path.join(out, name));
  copy(path.join(hyperframes, "LICENSE"), path.join(out, name, "LICENSE"));
}

// Motionboard, with the projects and audio from the same repository that its recipes would otherwise download
const motionboard = checkout(MOTIONBOARD, "motionboard", ["/skills/", "/source/", "/skill-media/", "/LICENSE", "/NOTICE"]);
const skill = path.join(out, "motionboard");
copy(path.join(motionboard, "skills/motionboard"), skill);
copy(path.join(motionboard, "source"), path.join(skill, "source"));
copy(path.join(motionboard, "skill-media"), path.join(skill, "film"));
for (const file of ["LICENSE", "NOTICE"]) copy(path.join(motionboard, file), path.join(skill, file));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`skills ready in ${out}`);
