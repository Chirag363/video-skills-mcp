import { SkillPreset } from "../types.js";

// `notes` say what a skill needs beyond this server. Skills are third-party work and are installed as published.
export const SKILL_PRESETS: SkillPreset[] = [
  {
    id: "motionboard",
    name: "Motionboard",
    description:
      "Launch videos and motion graphics skill with 120+ reusable shot recipes powered by HyperFrames.",
    repo: "krisyangdev/motionboard",
    repoUrl: "https://github.com/krisyangdev/motionboard",
    recommendedEngine: "hyperframes",
    categories: ["launch-video", "motion-graphics", "recipes"],
    license: "MIT",
    tested: true,
  },
  {
    id: "hyperframes",
    name: "HyperFrames Official Skills",
    description:
      "HeyGen's official open-source HTML/CSS/JS-to-MP4 deterministic video framework skills.",
    repo: "heygen-com/hyperframes",
    repoUrl: "https://github.com/heygen-com/hyperframes",
    recommendedEngine: "hyperframes",
    categories: ["framework", "hyperframes", "html-video", "launch-video"],
    license: "Apache-2.0",
    tested: true,
  },
  {
    id: "hyperframes-video-shotcraft",
    name: "HyperFrames Video Shotcraft",
    description:
      "Cinematography, pacing, and shotcraft guidance tailored for HyperFrames HTML-to-MP4 compositions.",
    repo: "louiseliu/hyperFrames-video-shotcraft",
    repoUrl: "https://github.com/louiseliu/hyperFrames-video-shotcraft",
    recommendedEngine: "hyperframes",
    categories: ["shotcraft", "hyperframes", "cinematography"],
    license: "Apache-2.0",
    tested: true,
  },
  {
    id: "brand-motion-design",
    name: "Brand Motion Design",
    description:
      "Brand-aligned motion design system covering typography choreography, color palettes, and kinetic identity.",
    repo: "ouerf-man/brand-motion-design-skill",
    repoUrl: "https://github.com/ouerf-man/brand-motion-design-skill",
    recommendedEngine: "hyperframes",
    categories: ["branding", "motion-design", "typography"],
    license: "MIT",
    notes: "Its scripts need ALLOW_UNSAFE_TOOLS.",
    tested: true,
  },
  {
    id: "video-shotcraft",
    name: "Video Shotcraft",
    description:
      "Structured storyboarding, visual rhythm, and shot-by-shot craft skill for code-generated videos.",
    repo: "SunCl8/video-shotcraft-skill",
    repoUrl: "https://github.com/SunCl8/video-shotcraft-skill",
    recommendedEngine: "remotion",
    categories: ["shotcraft", "storyboarding"],
    license: "Apache-2.0",
    notes: "Needs ALLOW_UNSAFE_TOOLS. Remotion requires a paid licence for for-profit organisations with more than 3 employees.",
    tested: true,
  },
  {
    id: "mascot-launch-video",
    name: "Mascot Launch Video",
    description:
      "Creates product launch videos featuring animated mascots, brand storytelling, and product scenes.",
    repo: "vedantlavale/mascot-launch-video",
    repoUrl: "https://github.com/vedantlavale/mascot-launch-video",
    recommendedEngine: "custom",
    categories: ["launch-video", "mascot", "branding"],
    license: "None stated",
    notes:
      "Needs ALLOW_UNSAFE_TOOLS and Python with OpenCV and NumPy, which the Docker image has. Mascot art can come from the person; the skill otherwise suggests Monid.ai, a paid third-party service, through a referral link. The repository has no licence, so ask its author before reusing its files.",
    tested: true,
  },
  {
    id: "remotion",
    name: "Remotion Official Skills",
    description:
      "Official Remotion agent skills for authoring React-based programmatic videos and rendering to MP4.",
    repo: "remotion-dev/skills",
    repoUrl: "https://github.com/remotion-dev/skills",
    recommendedEngine: "remotion",
    categories: ["framework", "remotion", "react-video"],
    license: "None stated for the skills; Remotion License for Remotion",
    notes:
      "Needs ALLOW_UNSAFE_TOOLS. Remotion is free for individuals and small teams; for-profit organisations with more than 3 employees need a paid company licence (https://remotion.dev/license).",
    tested: true,
  },
  {
    id: "openmontage",
    name: "OpenMontage",
    description:
      "Open-source agentic video production studio with multi-step research, scripting, editing, and rendering skills.",
    repo: "OpenMontageInc/OpenMontage",
    repoUrl: "https://github.com/OpenMontageInc/OpenMontage",
    wholeRepo: true,
    recommendedEngine: "openmontage",
    categories: ["studio", "pipeline", "editing", "multi-skill"],
    license: "AGPL-3.0",
    notes:
      "Needs ALLOW_UNSAFE_TOOLS and its Python and npm packages (`make setup`). Generated footage, voices and music use outside services that need their own paid keys. Its Remotion parts need a Remotion licence in larger companies.",
    tested: true,
  },
  {
    id: "make-awesome-video",
    name: "Make Awesome Video",
    description:
      "End-to-end programmatic video production skill for explainers, promos, and product showcases.",
    repo: "NewTurn2017/make-awesome-video",
    repoUrl: "https://github.com/NewTurn2017/make-awesome-video",
    recommendedEngine: "hyperframes",
    categories: ["general", "promo", "explainer"],
    license: "MIT",
    notes: "Uses HyperFrames, or Remotion on request. Its scripts need ALLOW_UNSAFE_TOOLS.",
    tested: false,
  },
  {
    id: "motion-tools-and-skills",
    name: "Motion Tools & Skills",
    description:
      "Collection of motion design utilities, animation primitives, and agent skills for video generation.",
    repo: "VisualxIntelligence/motion-tools-and-skills",
    repoUrl: "https://github.com/VisualxIntelligence/motion-tools-and-skills",
    recommendedEngine: "hyperframes",
    categories: ["motion-graphics", "tooling", "animations"],
    license: "MIT",
    notes: "Over 200 small skills for different tools. Install one with skillFilter.",
    tested: false,
  },
  {
    id: "website-to-video",
    name: "Website-to-Video (OpenMontage)",
    description:
      "Turns a live website URL or product brief into a launch/promo video using OpenMontage's website-to-video skill.",
    repo: "OpenMontageInc/OpenMontage",
    repoUrl: "https://github.com/OpenMontageInc/OpenMontage/tree/main/.agents/skills/website-to-video",
    skillFlag: "website-to-video",
    subpath: ".agents/skills/website-to-video",
    recommendedEngine: "hyperframes",
    categories: ["website-to-video", "launch-video", "marketing"],
    license: "AGPL-3.0",
    notes: "Reading the site with `npx hyperframes capture` needs ALLOW_UNSAFE_TOOLS and access to that site.",
    tested: false,
  },
  {
    id: "awesome-agent-video-skills",
    name: "Awesome Agent Video Skills (Directory)",
    description:
      "Curated community index of agent video skills. Use as a discovery reference to find new skills to install dynamically.",
    repo: "clonn/awesome-agent-video-skills",
    repoUrl: "https://github.com/clonn/awesome-agent-video-skills",
    recommendedEngine: "custom",
    categories: ["directory", "discovery"],
    license: "MIT",
    notes: "A list of links to other skills. It renders nothing itself.",
    tested: false,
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
