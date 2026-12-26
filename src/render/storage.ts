import fs from "node:fs";
import path from "node:path";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ServerConfig } from "../config.js";

export class MediaStorage {
  private s3Client?: S3Client;

  constructor(private readonly config: ServerConfig) {
    if (config.s3) {
      this.s3Client = new S3Client({
        region: config.s3.region,
        endpoint: config.s3.endpoint,
        forcePathStyle: config.s3.forcePathStyle,
        credentials:
          config.s3.accessKeyId && config.s3.secretAccessKey
            ? {
                accessKeyId: config.s3.accessKeyId,
                secretAccessKey: config.s3.secretAccessKey,
              }
            : undefined,
      });
    }
  }

  public isCloudUploadEnabled(): boolean {
    return Boolean(this.config.s3 && this.s3Client);
  }

  public buildHttpUrls(jobId: string, mediaToken: string): {
    downloadUrl: string;
    previewUrl: string;
    frameUrl: (filename: string) => string;
  } {
    const base = this.config.publicBaseUrl;
    const qs = `?token=${encodeURIComponent(mediaToken)}`;
    return {
      downloadUrl: `${base}/media/${encodeURIComponent(jobId)}/video.mp4${qs}`,
      previewUrl: `${base}/preview/${encodeURIComponent(jobId)}${qs}`,
      frameUrl: (filename: string) =>
        `${base}/media/${encodeURIComponent(jobId)}/frames/${encodeURIComponent(filename)}${qs}`,
    };
  }

  public async uploadVideo(jobId: string, localFilePath: string): Promise<string | undefined> {
    if (!this.config.s3 || !this.s3Client) {
      return undefined;
    }

    const ext = path.extname(localFilePath) || ".mp4";
    const key = `renders/${jobId}/video${ext}`;
    const body = fs.createReadStream(localFilePath);

    await this.s3Client.send(
      new PutObjectCommand({
        Bucket: this.config.s3.bucket,
        Key: key,
        Body: body,
        ContentType: ext === ".webm" ? "video/webm" : "video/mp4",
      })
    );

    if (this.config.s3.publicBaseUrl) {
      return `${this.config.s3.publicBaseUrl}/${key}`;
    }

    return getSignedUrl(
      this.s3Client,
      new GetObjectCommand({
        Bucket: this.config.s3.bucket,
        Key: key,
      }),
      { expiresIn: this.config.s3.signedUrlTtlSeconds }
    );
  }
}
