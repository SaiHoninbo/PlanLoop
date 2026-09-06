import { createHash } from "node:crypto";

/** D11 is a read-only comparison model; it does not grant runtime authority. */
export const D11_DIAGNOSTIC_ALGORITHM = "PLANLOOP_MCP_D11_DIAGNOSTICS_V1" as const;

export type D11DiagnosisCode =
  | "CONTINUITY_PASS"
  | "LOCAL_REPO_UNAVAILABLE"
  | "LOCAL_RUNTIME_FAILURE"
  | "TUNNEL_CONNECTOR_UNAVAILABLE"
  | "PUBLIC_ENDPOINT_FAILURE"
  | "HOST_CONNECTOR_UNAVAILABLE"
  | "RUNTIME_STALE"
  | "CLASSIFICATION_DRIFT"
  | "HOST_SCHEMA_STALE"
  | "CONVERSATION_BINDING_STALE"
  | "HOST_ADOPTION_PASS"
  | "NOT_OBSERVABLE";

export const D11_CONTINUITY_ORDER = [
  "LOCAL_REPO",
  "LOCAL_RUNTIME",
  "TUNNEL_CONNECTOR",
  "PUBLIC_ENDPOINT",
  "CHATGPT_CONNECTOR",
  "CONVERSATION_BINDING",
] as const;

export type D11ContinuityNode = typeof D11_CONTINUITY_ORDER[number];
export type D11ContinuityState = "PASS" | "FAIL" | "NOT_OBSERVABLE";
export type D11ContinuityReason = "UNAVAILABLE" | "STALE" | "MISMATCH" | "NOT_CONFIGURED" | "ACCESS_DENIED";

export interface D11ContinuityObservation {
  readonly state: D11ContinuityState;
  readonly reason?: D11ContinuityReason;
}

export type D11ContinuityInput = Partial<Record<D11ContinuityNode, D11ContinuityObservation>>;

export interface D11ContinuityNodeResult {
  readonly node: D11ContinuityNode;
  readonly state: D11ContinuityState;
  readonly reason?: D11ContinuityReason;
  readonly code?: D11DiagnosisCode;
}

export interface D11ContinuityDiagnosis {
  readonly algorithm: typeof D11_DIAGNOSTIC_ALGORITHM;
  readonly primary: D11DiagnosisCode;
  readonly nodes: readonly D11ContinuityNodeResult[];
  readonly earliest_failure?: D11ContinuityNode;
  readonly earliest_unproven?: D11ContinuityNode;
  readonly mismatches: readonly string[];
}

export interface D11ToolSurfaceObservation {
  readonly digest: string;
  readonly tool_names: readonly string[];
  readonly per_tool_digest?: Readonly<Record<string, string>>;
}

export interface D11ComparableObservation {
  readonly tool_surface: D11ToolSurfaceObservation;
  readonly config_digest?: string;
  readonly sidecar_digest?: string;
  readonly root_set_digest?: string;
  readonly classified_active_target_set_digest?: string;
  readonly active_alias_canary?: readonly string[];
  readonly runtime_identity?: string;
  readonly start_identity?: string;
}

export interface D11HostObservation {
  readonly availability: "OBSERVED" | "NOT_OBSERVABLE";
  readonly tool_surface?: D11ToolSurfaceObservation;
  readonly conversation_binding?: "FRESH" | "STALE" | "NOT_OBSERVABLE";
}

export interface D11Diagnosis {
  readonly algorithm: typeof D11_DIAGNOSTIC_ALGORITHM;
  readonly primary: D11DiagnosisCode;
  readonly codes: readonly D11DiagnosisCode[];
  readonly mismatches: readonly string[];
  readonly continuity?: D11ContinuityDiagnosis;
}

const CONTINUITY_FAILURE_CODES: Record<D11ContinuityNode, D11DiagnosisCode> = {
  LOCAL_REPO: "LOCAL_REPO_UNAVAILABLE",
  LOCAL_RUNTIME: "LOCAL_RUNTIME_FAILURE",
  TUNNEL_CONNECTOR: "TUNNEL_CONNECTOR_UNAVAILABLE",
  PUBLIC_ENDPOINT: "PUBLIC_ENDPOINT_FAILURE",
  CHATGPT_CONNECTOR: "HOST_CONNECTOR_UNAVAILABLE",
  CONVERSATION_BINDING: "CONVERSATION_BINDING_STALE",
};

function continuityFailureCode(node: D11ContinuityNode, reason?: D11ContinuityReason): D11DiagnosisCode {
  if (node === "CHATGPT_CONNECTOR" && reason === "STALE") return "HOST_SCHEMA_STALE";
  return CONTINUITY_FAILURE_CODES[node];
}

function normalizeContinuityObservation(value: unknown): D11ContinuityObservation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { state: "NOT_OBSERVABLE" };
  const candidate = value as Record<string, unknown>;
  const state = candidate.state;
  if (state !== "PASS" && state !== "FAIL" && state !== "NOT_OBSERVABLE") return { state: "NOT_OBSERVABLE" };
  const reason = candidate.reason;
  if (reason === undefined) return { state };
  if (reason === "UNAVAILABLE" || reason === "STALE" || reason === "MISMATCH" || reason === "NOT_CONFIGURED" || reason === "ACCESS_DENIED") return { state, reason };
  return { state: "NOT_OBSERVABLE" };
}

/**
 * Classify the transport chain without probing or inferring downstream
 * state. The first explicit failure wins; the first unknown node stops the
 * chain as NOT_OBSERVABLE, even if later observations claim failure.
 */
export function classifyD11Continuity(input: unknown): D11ContinuityDiagnosis {
  const record = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const nodes: D11ContinuityNodeResult[] = [];
  for (const node of D11_CONTINUITY_ORDER) {
    const observation = normalizeContinuityObservation(record[node]);
    if (observation.state === "FAIL") {
      const code = continuityFailureCode(node, observation.reason);
      nodes.push({ node, state: observation.state, ...(observation.reason ? { reason: observation.reason } : {}), code });
      return {
        algorithm: D11_DIAGNOSTIC_ALGORITHM,
        primary: code,
        nodes,
        earliest_failure: node,
        mismatches: [`continuity.${node}`],
      };
    }
    if (observation.state === "NOT_OBSERVABLE") {
      nodes.push({ node, state: observation.state, ...(observation.reason ? { reason: observation.reason } : {}) });
      return {
        algorithm: D11_DIAGNOSTIC_ALGORITHM,
        primary: "NOT_OBSERVABLE",
        nodes,
        earliest_unproven: node,
        mismatches: [`continuity.${node}`],
      };
    }
    nodes.push({ node, state: "PASS" });
  }
  return {
    algorithm: D11_DIAGNOSTIC_ALGORITHM,
    primary: "CONTINUITY_PASS",
    nodes,
    mismatches: [],
  };
}

function sameArray(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameRecord(left: Readonly<Record<string, string>> | undefined, right: Readonly<Record<string, string>> | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return sameArray(leftKeys, rightKeys) && leftKeys.every(key => left[key] === right[key]);
}

function sameToolSurface(left: D11ToolSurfaceObservation, right: D11ToolSurfaceObservation): boolean {
  return left.digest === right.digest &&
    sameArray(left.tool_names, right.tool_names) &&
    sameRecord(left.per_tool_digest, right.per_tool_digest);
}

function compareField<T>(name: string, left: T | undefined, right: T | undefined, mismatches: string[]): void {
  // An unavailable field is explicitly not observable, not a stale value.
  if (left === undefined || right === undefined) return;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (!sameArray(left as readonly string[], right as readonly string[])) mismatches.push(name);
    return;
  }
  if (left !== right) mismatches.push(name);
}

/** Classify only concrete, observed differences; unavailable host fields never become stale. */
export function classifyD11Observations(input: {
  readonly source: D11ComparableObservation;
  readonly runtime: D11ComparableObservation;
  readonly host: D11HostObservation;
}): D11Diagnosis {
  const sourceRuntimeMismatches: string[] = [];
  if (!sameToolSurface(input.source.tool_surface, input.runtime.tool_surface)) sourceRuntimeMismatches.push("tool_surface");
  compareField("runtime_identity", input.source.runtime_identity, input.runtime.runtime_identity, sourceRuntimeMismatches);
  compareField("start_identity", input.source.start_identity, input.runtime.start_identity, sourceRuntimeMismatches);
  compareField("config", input.source.config_digest, input.runtime.config_digest, sourceRuntimeMismatches);
  compareField("sidecar", input.source.sidecar_digest, input.runtime.sidecar_digest, sourceRuntimeMismatches);
  compareField("root_set", input.source.root_set_digest, input.runtime.root_set_digest, sourceRuntimeMismatches);
  compareField("classified_active_target_set", input.source.classified_active_target_set_digest, input.runtime.classified_active_target_set_digest, sourceRuntimeMismatches);
  compareField("active_alias_canary", input.source.active_alias_canary, input.runtime.active_alias_canary, sourceRuntimeMismatches);
  if (sourceRuntimeMismatches.includes("tool_surface") || sourceRuntimeMismatches.includes("runtime_identity") || sourceRuntimeMismatches.includes("start_identity")) {
    return {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "RUNTIME_STALE",
      codes: ["RUNTIME_STALE"],
      mismatches: sourceRuntimeMismatches,
    };
  }
  if (sourceRuntimeMismatches.length > 0) {
    return {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "CLASSIFICATION_DRIFT",
      codes: ["CLASSIFICATION_DRIFT"],
      mismatches: sourceRuntimeMismatches,
    };
  }
  if (input.host.availability !== "OBSERVED") {
    return {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "NOT_OBSERVABLE",
      codes: ["NOT_OBSERVABLE"],
      mismatches: ["host"],
    };
  }
  if (!input.host.tool_surface) {
    return {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "NOT_OBSERVABLE",
      codes: ["NOT_OBSERVABLE"],
      mismatches: ["host.tool_surface"],
    };
  }
  if (input.host.tool_surface && !sameToolSurface(input.host.tool_surface, input.runtime.tool_surface)) {
    return {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "HOST_SCHEMA_STALE",
      codes: ["HOST_SCHEMA_STALE"],
      mismatches: ["host.tool_surface"],
    };
  }
  if (input.host.conversation_binding === "STALE") {
    return {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "CONVERSATION_BINDING_STALE",
      codes: ["CONVERSATION_BINDING_STALE"],
      mismatches: ["conversation_binding"],
    };
  }
  if (input.host.conversation_binding === "NOT_OBSERVABLE") {
    return {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "NOT_OBSERVABLE",
      codes: ["NOT_OBSERVABLE"],
      mismatches: ["conversation_binding"],
    };
  }
  if (input.host.conversation_binding === undefined) {
    return {
      algorithm: D11_DIAGNOSTIC_ALGORITHM,
      primary: "NOT_OBSERVABLE",
      codes: ["NOT_OBSERVABLE"],
      mismatches: ["conversation_binding"],
    };
  }
  return {
    algorithm: D11_DIAGNOSTIC_ALGORITHM,
    primary: "HOST_ADOPTION_PASS",
    codes: ["HOST_ADOPTION_PASS"],
    mismatches: [],
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Hash a bounded JSON-safe projection without returning the underlying values. */
export function d11Digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}
