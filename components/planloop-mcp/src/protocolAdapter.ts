import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { MCP_MAX_REQUEST_BODY_BYTES } from "./mcpRequestLimits.js";

/** The protocol version implemented by the installed v1 SDK lane. */
export const LEGACY_PROTOCOL_VERSION = "2025-11-25" as const;

/** The current stable protocol is intentionally not enabled by this v1 runtime. */
export const MODERN_PROTOCOL_VERSION = "2026-07-28" as const;

export type ProtocolEra = "legacy-2025" | "modern-2026";

export interface ProtocolClassification {
  readonly era: ProtocolEra;
  readonly supported: boolean;
  readonly reason: "legacy-default" | "legacy-header" | "modern-runtime-gated";
}

export interface ProtocolAdapter {
  readonly id: "legacy-2025-v1-sdk";
  readonly productionDefault: true;
  readonly modernRuntimeEnabled: false;
  classify(protocolVersionHeader?: string): ProtocolClassification;
  createTransport(protocolVersionHeader?: string): StreamableHTTPServerTransport;
}

/**
 * Keep protocol selection at the HTTP seam.  The v1 SDK remains the only
 * executable lane until a separately installed v2 artifact is available.
 * Every request still receives a fresh stateless transport, so policy and
 * protocol state cannot leak between concurrent requests.
 */
export function createLegacyProtocolAdapter(): ProtocolAdapter {
  return {
    id: "legacy-2025-v1-sdk",
    productionDefault: true,
    modernRuntimeEnabled: false,
    classify(protocolVersionHeader) {
      if (!protocolVersionHeader) {
        return {
          era: "legacy-2025",
          supported: true,
          reason: "legacy-default",
        };
      }

      if (protocolVersionHeader === MODERN_PROTOCOL_VERSION) {
        return {
          era: "modern-2026",
          supported: false,
          reason: "modern-runtime-gated",
        };
      }

      return {
        era: "legacy-2025",
        supported: true,
        reason: "legacy-header",
      };
    },
    createTransport(protocolVersionHeader) {
      const classification = this.classify(protocolVersionHeader);
      // Keep the unsupported modern header on the v1 transport so the SDK
      // emits its deterministic 400/-32000 fail-closed response. No modern
      // request is silently downgraded into a claimed modern capability.
      void classification;
      return new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES,
      });
    },
  };
}
