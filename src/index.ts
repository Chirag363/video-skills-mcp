#!/usr/bin/env node
import { assertSafeToServe, ensureDataDirs, loadConfig } from "./config.js";
import { killAllOnExit } from "./process.js";
import { createAppContext } from "./server/createMcpServer.js";
import { startHttpServer } from "./transports/http.js";
import { startStdioServer } from "./transports/stdio.js";

async function main(): Promise<void> {
  const config = loadConfig(process.argv.slice(2));
  assertSafeToServe(config);
  killAllOnExit();
  ensureDataDirs(config);
  const ctx = createAppContext(config);
  void ctx.registry.preinstall();

  if (config.transport === "stdio") {
    await startStdioServer(ctx);
  } else {
    await startHttpServer(ctx);
  }
}

main().catch((err) => {
  console.error(`[video-skills-mcp] Could not start: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
