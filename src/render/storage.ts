import fs from "node:fs";
import path from "node:path";
import { ServerConfig } from "../config.js";

const MEDIA_TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska", ".gif": "image/gif",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".jpg": "image/jpeg", ".png": "image/png",
};

export function mediaType(fileName: string): string {
  return MEDIA_TYPES[path.extname(fileName).toLowerCase()] ?? "application/octet-stream";
}

export class MediaStorage {
  constructor(private readonly config: ServerConfig) {}

  public isCloudUploadEnabled(): boolean {
    return Boolean(this.config.s3);
  }

  /** `fileName` is the job's result, such as video.mp4 or audio.mp3. */
  public buildHttpUrls(jobId: string, mediaToken: string, fileName: string): {
    downloadUrl: string;
    previewUrl: string;
    frameUrl: (filename: string) => string;
  } | undefined {
    const base = this.config.publicBaseUrl;
    if (!base) return undefined;
    const qs = `?token=${encodeURIComponent(mediaToken)}`;
    return {
      downloadUrl: `${base}/media/${encodeURIComponent(jobId)}/${encodeURIComponent(fileName)}${qs}`,
      previewUrl: `${base}/preview/${encodeURIComponent(jobId)}${qs}`,
      frameUrl: (filename: string) =>
        `${base}/media/${encodeURIComponent(jobId)}/frames/${encodeURIComponent(filename)}${qs}`,
    };
  }

  public async uploadFile(jobId: string, localFilePath: string): Promise<string | undefined> {
    const s3 = this.config.s3;
    if (!s3) return undefined;
    // Loaded only for an upload: the SDK adds about 17 MB to a server that never uses it.
    const { S3Client, PutObjectCommand, GetObjectCommand } = await import("@aws-sdk/client-s3");
    const client = new S3Client({
      region: s3.region,
      endpoint: s3.endpoint,
      forcePathStyle: s3.forcePathStyle,
      credentials:
        s3.accessKeyId && s3.secretAccessKey
          ? { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey }
          : undefined,
    });
    const name = path.basename(localFilePath);
    const key = `renders/${jobId}/${name}`;
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: s3.bucket,
          Key: key,
          Body: fs.createReadStream(localFilePath),
          ContentType: mediaType(name),
        })
      );
      if (s3.publicBaseUrl) return `${s3.publicBaseUrl}/${key}`;
      const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
      return await getSignedUrl(client, new GetObjectCommand({ Bucket: s3.bucket, Key: key }), {
        expiresIn: s3.signedUrlTtlSeconds,
      });
    } finally {
      client.destroy();
    }
  }
}
