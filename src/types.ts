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
  skillFlag?: string;
  subpath?: string;
  /** Install the whole repository as one skill, for projects whose skills need the code next to them. */
  wholeRepo?: boolean;
  recommendedEngine: VideoEngine;
  categories: string[];
  license: string;
  /** What it needs besides this server, and anything to know before using it. */
  notes?: string;
  /** Rendered end to end with this server. */
  tested: boolean;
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
  audience?: string;
  features?: string[];
  callToAction?: string;
  music?: string;
  claims?: Array<{ claim: string; source: string }>;
  extra?: Record<string, unknown>;
}

export interface StagedAsset {
  name: string;
  relativePath: string;
  kind: "image" | "video" | "audio" | "font" | "svg" | "text" | "other";
  sizeBytes: number;
  mimeType: string;
  source: "url" | "base64" | "text" | "repo" | "upload" | "job" | "file";
  sourceRef?: string;
  /** References guide the style only. They are kept out of assets/ so they cannot end up in the video. */
  role?: "asset" | "reference";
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
  audioCodec?: string;
  hasAudio?: boolean;
  sizeBytes: number;
}

export interface KeyframeArtifact {
  timestampSec: number;
  filename: string;
  localPath: string;
  url?: string;
}

export interface AudioTrack {
  path: string;
  startSec?: number;
  volume?: number;
  loop?: boolean;
}

export interface RenderJob {
  id: string;
  workspaceId: string;
  engine: VideoEngine;
  /** Set for processing jobs, such as "trim" or "compress". */
  operation?: string;
  status: RenderStatus;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  renderSeconds?: number;
  command: string;
  outputPath: string;
  /** For clients of this server: GET it with the same key. */
  downloadPath: string;
  downloadUrl?: string;
  previewUrl?: string;
  cloudUrl?: string;
  mediaToken: string;
  metadata?: VideoMetadata;
  keyframes: KeyframeArtifact[];
  logs: string[];
  note?: string;
  error?: string;
}
