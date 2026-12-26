export type VideoEngine =
  | "hyperframes"
  | "remotion"
  | "html-playwright"
  | "openmontage"
  | "ffmpeg"
  | "custom";

export interface SkillPreset {
  id: string;
  name: string;
  description: string;
  repo: string;
  repoUrl: string;
  installMethod: "npx-skills" | "git-clone";
  skillFlag?: string;
  subpath?: string;
  recommendedEngine: VideoEngine;
  categories: string[];
  supportsRepoMode: boolean;
  supportsAssetMode: boolean;
  isCatalogReference?: boolean;
}

export interface InstalledSkill {
  name: string;
  description: string;
  dir: string;
  skillMdPath: string;
  source: string;
  presetId?: string;
  installedAt: string;
  engineHint: VideoEngine;
  files: string[];
  frontmatter: Record<string, unknown>;
}

export type WorkspaceMode = "assets" | "github-repo";

export interface BrandKit {
  primaryColor?: string;
  secondaryColor?: string;
  backgroundColor?: string;
  textColor?: string;
  fonts?: string[];
  tone?: string;
}

export interface VideoBrief {
  title: string;
  tagline?: string;
  description?: string;
  script?: string;
  targetDurationSec?: number;
  aspectRatio?: "16:9" | "9:16" | "1:1" | "4:5";
  websiteUrl?: string;
  styleNotes?: string;
  brand?: BrandKit;
  extra?: Record<string, unknown>;
}

export interface StagedAsset {
  name: string;
  relativePath: string;
  kind: "image" | "video" | "audio" | "font" | "svg" | "text" | "other";
  sizeBytes: number;
  mimeType: string;
  source: "url" | "base64" | "text" | "repo" | "local";
  sourceRef?: string;
  addedAt: string;
}

export interface RepoAssetEntry {
  relativePath: string;
  kind: StagedAsset["kind"];
  sizeBytes: number;
}

export interface RepoAnalysis {
  repoUrl: string;
  ref?: string;
  commitSha?: string;
  name?: string;
  description?: string;
  homepage?: string;
  readmeExcerpt?: string;
  packageScripts?: Record<string, string>;
  detectedFrameworks: string[];
  detectedColors: string[];
  detectedAssets: RepoAssetEntry[];
  topLevelEntries: string[];
}

export interface WorkspaceManifest {
  id: string;
  mode: WorkspaceMode;
  createdAt: string;
  updatedAt: string;
  rootDir: string;
  assetsDir: string;
  videoDir: string;
  repoDir?: string;
  attachedSkills: string[];
  brief: VideoBrief;
  assets: StagedAsset[];
  repoAnalysis?: RepoAnalysis;
}

export type RenderStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface VideoMetadata {
  durationSec?: number;
  width?: number;
  height?: number;
  fps?: number;
  codec?: string;
  sizeBytes: number;
}

export interface KeyframeArtifact {
  timestampSec: number;
  filename: string;
  localPath: string;
  url?: string;
}

export interface RenderJob {
  id: string;
  workspaceId: string;
  engine: VideoEngine;
  status: RenderStatus;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  command: string;
  outputPath: string;
  downloadUrl?: string;
  previewUrl?: string;
  cloudUrl?: string;
  mediaToken: string;
  metadata?: VideoMetadata;
  keyframes: KeyframeArtifact[];
  logs: string[];
  error?: string;
}
