/** Formats we read. Playlists and other formats that point at further files or addresses are not in it. */
const MEDIA_FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,flv,asf,ogg,mp3,wav,flac,aac,gif";
export const SUBTITLE_FORMATS = "srt,webvtt,ass";

/** Goes before every input file: no network, and only the formats listed. */
export const inputGuard = (formats = MEDIA_FORMATS): string[] => [
  "-protocol_whitelist", "file,pipe", "-format_whitelist", formats,
];

/**
 * H.264 settings with the look of the defaults and less than half the memory (507 MB -> 233 MB at 1080p).
 * x264 otherwise keeps 40 or more uncompressed frames waiting.
 */
export function x264Args(threads: number, quality: string[] = ["-crf", "18"], preset = "medium"): string[] {
  return [
    "-c:v", "libx264", "-preset", preset, ...quality, "-pix_fmt", "yuv420p",
    "-x264-params", "rc-lookahead=10:sync-lookahead=0", "-threads", String(threads),
  ];
}
