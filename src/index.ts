#!/usr/bin/env node
/**
 * @42fai/calcom-mcp — MCP server for Cal.com.
 *
 * Entry point. Reads env, registers the 8 tools from src/tools.ts, wires
 * the MCP stdio transport, and hands off control. No business logic here.
 *
 * Spec: docs/SPEC.md
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { CalcomError, loadConfig } from "./calcom.js";
import { TOOLS, TOOLS_BY_NAME } from "./tools.js";

// Redirect stdout writes to stderr — MCP stdio uses stdout for protocol frames.
const originalLog = console.log;
console.log = (...args: unknown[]) => console.error(...args);
void originalLog;

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const server = new Server(
  {
    name: "@42fai/calcom-mcp",
    version: "0.1.0",
  },
  {
    capabilities: {
      tools: {},
    },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }],
    };
  }
  try {
    const result = await tool.handler(args ?? {}, config);
    return {
      content: [
        { type: "text", text: JSON.stringify(result, null, 2) },
      ],
    };
  } catch (err) {
    const message =
      err instanceof CalcomError
        ? err.message
        : err instanceof Error
          ? err.message
          : "Unknown error";
    return {
      isError: true,
      content: [{ type: "text", text: message }],
    };
  }
});

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("@42fai/calcom-mcp running on stdio");
}

const shutdown = (signal: NodeJS.Signals) => {
  console.error(`Received ${signal}, shutting down.`);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

main().catch((err) => {
  console.error("Fatal error in main():", err);
  process.exit(1);
});
