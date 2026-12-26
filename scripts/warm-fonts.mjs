// Fills HyperFrames' font cache at image build time, so common fonts work without internet: node warm-fonts.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const FAMILIES = [
  "Inter", "Montserrat", "Outfit", "Nunito", "Oswald", "League Gothic", "Archivo Black", "Space Mono", "IBM Plex Mono",
  "JetBrains Mono", "EB Garamond", "Playfair Display", "Source Code Pro", "Roboto", "Open Sans", "Lato", "Poppins",
];
const WEIGHTS = [300, 400, 500, 600, 700, 800, 900];
const pkg = path.dirname(createRequire(import.meta.url).resolve("hyperframes/package.json"));
const { bin } = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8"));
const cli = path.join(pkg, typeof bin === "string" ? bin : bin.hyperframes);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "warm-fonts-"));

const text = FAMILIES.flatMap((family) =>
  WEIGHTS.map((weight) => `<span style="font-family:'${family}',sans-serif;font-weight:${weight}">Aa1 </span>`)
).join("");
fs.writeFileSync(
  path.join(dir, "index.html"),
  `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root" data-composition-id="main" data-start="0" data-duration="0.2" data-width="640" data-height="360" data-no-timeline>${text}</div></body></html>`
);
execFileSync(process.execPath, [cli, "render", "--quality", "draft", "--workers", "1", "--no-browser-gpu", "--output", path.join(dir, "out.mp4")], {
  cwd: dir,
  stdio: ["ignore", "inherit", "inherit"],
});
fs.rmSync(dir, { recursive: true, force: true });
