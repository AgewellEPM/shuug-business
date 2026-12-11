import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";

const featureTools = ["feature_build_start", "feature_build_status", "feature_build_show", "verify_feature_build"];

/** Connect this Shuug workspace to the feature builder of the local application selected at launch. */
export async function connectFeatureWorkspace(entry) {
  if (!entry || !isAbsolute(entry) || !entry.endsWith(".mjs") || !(await stat(entry)).isFile()) {
    throw new Error("Select the installed application’s absolute MCP server .mjs path.");
  }
  const app = new Client({ name: "shuug-feature-client", version: "1.0.0" });
  const server = new Server({ name: "shuug-feature-workspace", version: "1.0.0" }, {
    capabilities: { tools: {} },
    instructions: "Build features in the connected application. Describe the current view, intended behavior and acceptance check. Keep the request ID for retries. Read the saved stage and use feature_build_show when the owner asks to see progress.",
  });
  try {
    await app.connect(new StdioClientTransport({ command: process.execPath, args: [entry], stderr: "inherit" }));
    const advertised = new Map();
    let cursor;
    do {
      const page = await app.listTools(cursor ? { cursor } : {});
      for (const tool of page.tools) if (featureTools.includes(tool.name)) advertised.set(tool.name, tool);
      cursor = page.nextCursor;
    } while (cursor);
    for (const required of ["feature_build_start", "feature_build_status"]) {
      if (!advertised.has(required)) throw new Error("The connected application must expose " + required + ".");
    }
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...advertised.values()] }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (!advertised.has(params.name)) throw new McpError(ErrorCode.InvalidParams, "Unknown feature tool.");
      return app.callTool({ name: params.name, arguments: params.arguments ?? {} });
    });
    server.onclose = () => { void app.close(); };
    await server.connect(new StdioServerTransport());
  } catch (error) {
    await app.close();
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  connectFeatureWorkspace(process.argv[2]).catch(error => {
    console.error(error instanceof Error ? error.message : "Shuug feature workspace could not start.");
    process.exitCode = 1;
  });
}
