import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import fs from "node:fs/promises";
import path from "node:path";
import { LEGACY_LOCAL_PORT, parseConfig } from "./config.js";
import { createPolicyContext } from "./policy.js";
import { registerListDirTool } from "./tools/listDir.js";
import { registerReadFileTool } from "./tools/readFile.js";
import { registerSearchTextTool } from "./tools/searchText.js";

type ToolResult = {
  isError?: boolean;
  structuredContent?: {
    errors?: Array<{ code?: string }>;
    data?: Record<string, unknown>;
  };
};
type ToolHandler = (input: Record<string, unknown>) => Promise<ToolResult>;

const [alias, rootPath, metadataPath] = process.argv.slice(2);
if (!alias || !rootPath || !metadataPath) {
  console.error("LOCAL_TOOL_SMOKE=INVALID_ARGUMENTS");
  process.exit(2);
}

process.env.MCP_PROJECT_TARGETS_FILE = metadataPath;
const rootArgs: string[] = [];
const rootsFile = process.env.MCP_ROOTS_FILE;
if (rootsFile) {
  const configText = await fs.readFile(rootsFile, "utf8");
  for (const rawLine of configText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    rootArgs.push("--root-map", line);
  }
} else {
  rootArgs.push("--root-map", `${alias}=${rootPath}`);
}
const config = parseConfig([...rootArgs, "--port", String(LEGACY_LOCAL_PORT)]);
const selectedRoot = config.roots.find(candidate => candidate.alias === alias);
if (!selectedRoot || path.resolve(selectedRoot.path) !== path.resolve(rootPath)) {
  console.error("LOCAL_TOOL_SMOKE=FAIL root_mapping_mismatch");
  process.exit(1);
}
const context = await createPolicyContext(config);
const handlers = new Map<string, ToolHandler>();
const server = {
  registerTool(name: string, _definition: unknown, callback: ToolHandler) {
    handlers.set(name, callback);
  },
} as unknown as McpServer;
registerListDirTool(server, context);
registerReadFileTool(server, context);
registerSearchTextTool(server, context);

const call = async (name: string, input: Record<string, unknown>): Promise<ToolResult> => {
  const handler = handlers.get(name);
  if (!handler) throw new Error(`SMOKE_TOOL_MISSING:${name}`);
  return handler(input);
};
const hasErrors = (result: ToolResult): boolean => Boolean(result.isError || (result.structuredContent?.errors?.length ?? 0) > 0);
const errorCodes = (result: ToolResult): string => (result.structuredContent?.errors ?? []).map(error => error.code || "UNKNOWN").join(",") || "UNKNOWN";
const base = { repository_alias: alias, source_scope: "LOCAL_ONLY" };
const listing = await call("list_dir", { ...base, relative_path: "." });
const entries = listing.structuredContent?.data?.entries;
if (hasErrors(listing) || !Array.isArray(entries)) {
  console.error(`LOCAL_TOOL_SMOKE=FAIL list_dir=${errorCodes(listing)}`);
  process.exit(1);
}

const readableExtensions = new Set([".txt", ".md", ".json", ".yaml", ".yml", ".ts", ".js", ".swift", ".log", ".csv", ".xml", ".html", ".css", ".sh"]);
for (const entry of entries) {
  if (!entry || typeof entry !== "object") continue;
  const record = entry as Record<string, unknown>;
  if (record.type !== "file" || typeof record.name !== "string" || typeof record.size !== "number" || record.size <= 0 || record.size > 16 * 1024) continue;
  if (!readableExtensions.has(record.name.toLowerCase().slice(record.name.lastIndexOf(".")))) continue;
  const read = await call("read_file", { ...base, relative_path: record.name, max_bytes: 16 * 1024 });
  const content = read.structuredContent?.data?.content;
  if (hasErrors(read) || typeof content !== "string" || content.trim() === "") {
    if (hasErrors(read)) console.error(`LOCAL_TOOL_SMOKE=FAIL read_file=${errorCodes(read)}`);
    continue;
  }
  const query = content.match(/[A-Za-z0-9_]{4,}/u)?.[0];
  if (!query) continue;
  const search = await call("search_text", { ...base, relative_path: record.name, query });
  const matches = search.structuredContent?.data?.matches;
  if (hasErrors(search) || !Array.isArray(matches) || matches.length === 0) {
    if (hasErrors(search)) console.error(`LOCAL_TOOL_SMOKE=FAIL search_text=${errorCodes(search)}`);
    continue;
  }
  console.log("LOCAL_TOOL_SMOKE=PASS list_dir=PASS read_file=PASS search_text=PASS");
  process.exit(0);
}

console.error("LOCAL_TOOL_SMOKE=PARTIAL list_dir=PASS read_file=NO_SAFE_TEXT_FILE search_text=NOT_RUN");
process.exit(1);
