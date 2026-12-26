#!/usr/bin/env node
import { ensureDataDirs, loadConfig } from "./config.js";
import { createAppContext } from "./server/createMcpServer.js";
import { startHttpServer } from "./transports/http.js";
import { startStdioServer } from "./transports/stdio.js";

async function main(): Promise<void> {
  const config = loadConfig(process.argv.slice(2));
  ensureDataDirs(config);
  const ctx = createAppContext(config);

  if (config.transport === "stdio") {
    await startStdioServer(ctx);
  } else {
    await startHttpServer(ctx);
  }
}

main().catch((err) => {
  console.error("[video-skills-mcp] Fatal startup error:", err);
  process.exit(1);
});
