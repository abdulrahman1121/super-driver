import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.ts";
import { createServer } from "./server.ts";

// stdout belongs to the MCP protocol: all logging goes to stderr.
process.on("unhandledRejection", (e) =>
  console.error("[superdriver-mcp] unhandled rejection:", e),
);

const config = loadConfig();
const server = createServer(config);
await server.connect(new StdioServerTransport());
console.error(
  `[superdriver-mcp] ready. lessons: ${config.contentDir} | guide: ${config.guideFile} | reviews: ${config.reviewsDir}`,
);
