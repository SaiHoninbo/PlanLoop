import {
  createMcpHandler,
  isLegacyRequest,
  type McpServer,
} from "@modelcontextprotocol/server";
import {
  toNodeHandler,
  toWebRequest,
  type NodeIncomingMessageLike,
  type NodeServerResponseLike,
} from "@modelcontextprotocol/node";
import { MCP_MAX_REQUEST_BODY_BYTES } from "./mcpRequestLimits.js";

export const MODERN_RUNTIME_ENABLEMENT_ENV = "PLANLOOP_MCP_MODERN_RUNTIME_ENABLED" as const;
/**
 * ChatGPT and other MCP clients may still negotiate any of the published
 * 2025 revisions. Keep this an explicit allow-list: accepting every
 * date-shaped value would turn a protocol typo or future incompatible
 * revision into an accidental legacy downgrade.
 */
const LEGACY_PROTOCOL_VERSIONS = new Set([
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
]);
const MODERN_PROTOCOL_VERSION = "2026-07-28" as const;

export type ProtocolVersionHeaderValidation =
  | { valid: true; value?: string }
  | { valid: false; code: -32602 | -32022; reason: "duplicate" | "malformed" | "unknown"; message: string };

/** Validate the HTTP protocol header before any legacy transport is created. */
export function validateProtocolVersionHeader(
  header: string | string[] | undefined,
): ProtocolVersionHeaderValidation {
  if (header === undefined) return { valid: true };
  if (Array.isArray(header)) {
    return {
      valid: false,
      code: -32602,
      reason: "duplicate",
      message: "MCP-Protocol-Version must appear exactly once.",
    };
  }
  if (header.includes(",")) {
    return {
      valid: false,
      code: -32602,
      reason: "duplicate",
      message: "MCP-Protocol-Version must not be comma-joined.",
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(header)) {
    return {
      valid: false,
      code: -32602,
      reason: "malformed",
      message: "MCP-Protocol-Version must be an ISO date version.",
    };
  }
  if (!LEGACY_PROTOCOL_VERSIONS.has(header) && header !== MODERN_PROTOCOL_VERSION) {
    return {
      valid: false,
      code: -32022,
      reason: "unknown",
      message: `Unsupported MCP protocol version: ${header}.`,
    };
  }
  return { valid: true, value: header };
}

export function writeProtocolVersionHeaderError(
  response: NodeServerResponseLike & { status?: (code: number) => unknown; json?: (value: unknown) => unknown },
  validation: Extract<ProtocolVersionHeaderValidation, { valid: false }>,
): void {
  const payload = {
    jsonrpc: "2.0",
    error: { code: validation.code, message: validation.message },
    id: null,
  };
  if (typeof response.status === "function" && typeof response.json === "function") {
    response.status(400);
    response.json(payload);
    return;
  }
  response.writeHead(400, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

export function isModernRuntimeEnabled(): boolean {
  return process.env[MODERN_RUNTIME_ENABLEMENT_ENV] === "true";
}

/**
 * Use the v2 SDK's own request classifier.  Header-only routing is not
 * sufficient because the 2026 envelope and protocol header must agree.
 */
export async function isModernProtocolRequest(
  request: NodeIncomingMessageLike,
  parsedBody: unknown,
): Promise<boolean> {
  const webRequest = await toWebRequest(request, parsedBody);
  return !(await isLegacyRequest(webRequest, parsedBody));
}

export function writeModernRuntimeDisabled(
  response: NodeServerResponseLike & { status?: (code: number) => unknown; json?: (value: unknown) => unknown },
): void {
  if (typeof response.status === "function" && typeof response.json === "function") {
    response.status(400);
    response.json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Modern MCP 2026-07-28 runtime is disabled; no silent downgrade is permitted.",
      },
      id: null,
    });
    return;
  }

  response.writeHead(400, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: "Modern MCP 2026-07-28 runtime is disabled; no silent downgrade is permitted.",
    },
    id: null,
  }));
}

/**
 * A request-scoped v2 handler.  The v2 factory is invoked for each exchange,
 * and the closure binds the context for only this request.
 */
export function createModernProtocolHandler<Context>(
  context: Context,
  buildServer: (context: Context) => McpServer,
): {
  handle: (request: NodeIncomingMessageLike, response: NodeServerResponseLike, parsedBody: unknown) => Promise<void>;
  close: () => Promise<void>;
} {
  const handler = createMcpHandler(
    () => buildServer(context),
    { legacy: "reject", responseMode: "json", maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES },
  );
  const nodeHandler = toNodeHandler(handler, { maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES });

  return {
    async handle(request, response, parsedBody) {
      try {
        await nodeHandler(request, response, parsedBody);
      } finally {
        await handler.close();
      }
    },
    close: handler.close,
  };
}
