import { RenderJob } from "../../types.js";

export function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

export function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `Error: ${message}` }],
  };
}

/** A job as a client sees it: without its link token, and with the last log lines only. */
export function jobView(job: RenderJob, logLines: number) {
  return { ...job, mediaToken: undefined, logs: job.logs.slice(-logLines) };
}
