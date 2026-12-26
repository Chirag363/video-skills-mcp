import { SkillPreset } from "../types.js";

export const SKILL_PRESETS: SkillPreset[] = [
  {
    id: "mascot-launch-video",
    name: "Mascot Launch Video",
    description:
      "Creates product launch videos featuring animated mascots, brand storytelling, and product scenes.",
    repo: "vedantlavale/mascot-launch-video",
    repoUrl: "https://github.com/vedantlavale/mascot-launch-video",
    installMethod: "npx-skills",
    recommendedEngine: "remotion",
    categories: ["launch-video", "mascot", "branding"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "motionboard",
    name: "Motionboard",
    description:
      "Launch videos and motion graphics skill with 120+ reusable shot recipes powered by HyperFrames.",
    repo: "krisyangdev/motionboard",
    repoUrl: "https://github.com/krisyangdev/motionboard",
    installMethod: "npx-skills",
    recommendedEngine: "hyperframes",
    categories: ["launch-video", "motion-graphics", "recipes"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "hyperframes-video-shotcraft",
    name: "HyperFrames Video Shotcraft",
    description:
      "Cinematography, pacing, and shotcraft guidance tailored for HyperFrames HTML-to-MP4 compositions.",
    repo: "louiseliu/hyperFrames-video-shotcraft",
    repoUrl: "https://github.com/louiseliu/hyperFrames-video-shotcraft",
    installMethod: "npx-skills",
    recommendedEngine: "hyperframes",
    categories: ["shotcraft", "hyperframes", "cinematography"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "make-awesome-video",
    name: "Make Awesome Video",
    description:
      "End-to-end programmatic video production skill for explainers, promos, and product showcases.",
    repo: "NewTurn2017/make-awesome-video",
    repoUrl: "https://github.com/NewTurn2017/make-awesome-video",
    installMethod: "npx-skills",
    recommendedEngine: "html-playwright",
    categories: ["general", "promo", "explainer"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "hyperframes",
    name: "HyperFrames Official Skills",
    description:
      "HeyGen's official open-source HTML/CSS/JS-to-MP4 deterministic video framework skills.",
    repo: "heygen-com/hyperframes",
    repoUrl: "https://github.com/heygen-com/hyperframes",
    installMethod: "npx-skills",
    recommendedEngine: "hyperframes",
    categories: ["framework", "hyperframes", "html-video", "launch-video"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "brand-motion-design",
    name: "Brand Motion Design",
    description:
      "Brand-aligned motion design system covering typography choreography, color palettes, and kinetic identity.",
    repo: "ouerf-man/brand-motion-design-skill",
    repoUrl: "https://github.com/ouerf-man/brand-motion-design-skill",
    installMethod: "npx-skills",
    recommendedEngine: "html-playwright",
    categories: ["branding", "motion-design", "typography"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "video-shotcraft",
    name: "Video Shotcraft",
    description:
      "Structured storyboarding, visual rhythm, and shot-by-shot craft skill for code-generated videos.",
    repo: "SunCl8/video-shotcraft-skill",
    repoUrl: "https://github.com/SunCl8/video-shotcraft-skill",
    installMethod: "npx-skills",
    recommendedEngine: "html-playwright",
    categories: ["shotcraft", "storyboarding"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "motion-tools-and-skills",
    name: "Motion Tools & Skills",
    description:
      "Collection of motion design utilities, animation primitives, and agent skills for video generation.",
    repo: "VisualxIntelligence/motion-tools-and-skills",
    repoUrl: "https://github.com/VisualxIntelligence/motion-tools-and-skills",
    installMethod: "npx-skills",
    recommendedEngine: "html-playwright",
    categories: ["motion-graphics", "tooling", "animations"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "remotion",
    name: "Remotion Official Skills",
    description:
      "Official Remotion agent skills for authoring React-based programmatic videos and rendering to MP4.",
    repo: "remotion-dev/skills",
    repoUrl: "https://github.com/remotion-dev/skills",
    installMethod: "npx-skills",
    recommendedEngine: "remotion",
    categories: ["framework", "remotion", "react-video"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "openmontage",
    name: "OpenMontage",
    description:
      "Open-source agentic video production studio with multi-step research, scripting, editing, and rendering skills.",
    repo: "OpenMontageInc/OpenMontage",
    repoUrl: "https://github.com/OpenMontageInc/OpenMontage",
    installMethod: "git-clone",
    recommendedEngine: "openmontage",
    categories: ["studio", "pipeline", "editing", "multi-skill"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "website-to-video",
    name: "Website-to-Video (OpenMontage)",
    description:
      "Turns a live website URL or product brief into a launch/promo video using OpenMontage's website-to-video skill.",
    repo: "OpenMontageInc/OpenMontage",
    repoUrl: "https://github.com/OpenMontageInc/OpenMontage/tree/main/.agents/skills/website-to-video",
    installMethod: "npx-skills",
    skillFlag: "website-to-video",
    subpath: ".agents/skills/website-to-video",
    recommendedEngine: "openmontage",
    categories: ["website-to-video", "launch-video", "marketing"],
    supportsRepoMode: true,
    supportsAssetMode: true,
  },
  {
    id: "awesome-agent-video-skills",
    name: "Awesome Agent Video Skills (Directory)",
    description:
      "Curated community index of agent video skills. Use as a discovery reference to find new skills to install dynamically.",
    repo: "clonn/awesome-agent-video-skills",
    repoUrl: "https://github.com/clonn/awesome-agent-video-skills",
    installMethod: "git-clone",
    recommendedEngine: "custom",
    categories: ["directory", "discovery"],
    supportsRepoMode: false,
    supportsAssetMode: false,
    isCatalogReference: true,
  },
];

export function findPreset(idOrName: string): SkillPreset | undefined {
  const normalized = idOrName.trim().toLowerCase();
  return SKILL_PRESETS.find(
    (p) =>
      p.id.toLowerCase() === normalized ||
      p.name.toLowerCase() === normalized ||
      p.repo.toLowerCase() === normalized
  );
}
