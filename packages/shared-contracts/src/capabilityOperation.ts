import type { RegisteredCapabilityId } from "./capabilityPolicy.js";

/**
 * Canonical operation-to-capability mapping for the current product surfaces.
 * The registry is deliberately explicit: an operation not present here is
 * unmapped and must fail closed at an admission boundary.
 */
export type CapabilityOperationRequirement = readonly [RegisteredCapabilityId, ...RegisteredCapabilityId[]];

export const CAPABILITY_OPERATION_REQUIREMENTS = Object.freeze({
  "mcp.list_dir": "LOCAL_REPO_READONLY",
  "mcp.list_repositories": "LOCAL_REPO_READONLY",
  "mcp.planloop_context_get": "LOCAL_REPO_READONLY",
  "mcp.planloop_engineering_work_status_get": "LOCAL_REPO_READONLY",
  "mcp.planloop_genesis_admission_intent_prepare": "LOCAL_REPO_READONLY",
  "mcp.planloop_goal_state_get": "LOCAL_REPO_READONLY",
  "mcp.planloop_implementation_gap_get": "LOCAL_REPO_READONLY",
  "mcp.planloop_project_state_get": "LOCAL_REPO_READONLY",
  "mcp.planloop_review_packet_get": "LOCAL_REPO_READONLY",
  "mcp.planloop_run_get": "LOCAL_REPO_READONLY",
  "mcp.planloop_runs_list": "LOCAL_REPO_READONLY",
  "mcp.planloop_source_change_summary_get": "LOCAL_REPO_READONLY",
  "mcp.read_file": "LOCAL_REPO_READONLY",
  "mcp.read_files": "LOCAL_REPO_READONLY",
  "mcp.repo_git_snapshot_get": "LOCAL_REPO_READONLY",
  "mcp.resolve_repository": "LOCAL_REPO_READONLY",
  "mcp.review_skills_list": "LOCAL_REPO_READONLY",
  "mcp.review_skills_resolve": "LOCAL_REPO_READONLY",
  "mcp.review_skills_validate": "LOCAL_REPO_READONLY",
  "mcp.search_text": "LOCAL_REPO_READONLY",
  "projects.projects_list": "CLOUD_SYNC",
  "projects.project_cards_list": "CLOUD_SYNC",
  "projects.project_create": "CLOUD_SYNC",
  "projects.project_card_create": "CLOUD_SYNC",
  "projects.project_cards_batch_delete": "CLOUD_SYNC",
  "pm.planloop_pm_context_get": "CLOUD_SYNC",
  "pm.planloop_engineering_intent_create": "CLOUD_SYNC",
  "pm.planloop_engineering_intent_revision_append": "CLOUD_SYNC",
  "pm.planloop_engineering_intent_goal_version_create": "CLOUD_SYNC",
  "pm.planloop_engineering_intent_goal_version_activate": "CLOUD_SYNC",
  "pm.planloop_engineering_intent_goal_link": "CLOUD_SYNC",
  "runtime.source_mutation": "LOCAL_SOURCE_WRITE",
  "runtime.test_build": "TEST_BUILD",
  // AUTO_REPAIR is deliberately compositional: it never implies the source
  // write or verification capabilities needed to perform the repair.
  "runtime.auto_repair": ["AUTO_REPAIR", "LOCAL_SOURCE_WRITE", "TEST_BUILD"],
  "runtime.independent_verifier": "INDEPENDENT_VERIFIER",
  "runtime.git_lifecycle": "GIT_LIFECYCLE",
  "runtime.cloud_sync": "CLOUD_SYNC",
  "runtime.plugin_sync": "PLUGIN_SYNC",
  "runtime.multi_agent": "MULTI_AGENT",
  "runtime.external_mcp_connector": "EXTERNAL_MCP_CONNECTORS",
} as const satisfies Readonly<Record<string, RegisteredCapabilityId | CapabilityOperationRequirement>>);

export type CapabilityOperation = keyof typeof CAPABILITY_OPERATION_REQUIREMENTS;

export function requiredCapabilitiesForOperation(operation: string): CapabilityOperationRequirement | null {
  const requirement = CAPABILITY_OPERATION_REQUIREMENTS[operation as CapabilityOperation];
  if (!requirement) return null;
  return (Array.isArray(requirement) ? requirement : [requirement]) as CapabilityOperationRequirement;
}

export function requiredCapabilityForOperation(operation: string): RegisteredCapabilityId | null {
  return requiredCapabilitiesForOperation(operation)?.[0] ?? null;
}

export function assertKnownCapabilityOperation(operation: string): CapabilityOperationRequirement {
  const capabilities = requiredCapabilitiesForOperation(operation);
  if (!capabilities) throw new Error(`Unmapped protected operation: ${operation}`);
  return capabilities;
}
