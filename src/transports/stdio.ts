import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AppContext, createMcpServer } from "../server/createMcpServer.js";

export async function startStdioServer(ctx: AppContext): Promise<void> {
  const server = createMcpServer(ctx);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // The client is gone: stop any render instead of finishing it for nobody.
  process.stdin.on("end", () => process.exit(0));
  console.error(
    `[video-skills-mcp] stdio transport ready (dataDir=${ctx.config.dataDir}, skills=${ctx.registry.listInstalled().length})`
  );
}
