import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  canonicalGoalVersionBytes,
  canonicalJson,
  engineeringIntentDigest,
  engineeringIntentToGoalContractPayloadV2,
  ENGINEERING_PROPOSAL_POLICY_VERSION,
  GOAL_CONTRACT_SCHEMA_VERSION_V2,
  parseEngineeringIntentByVersion,
  parseGoalContractPayloadByVersion,
  validateEngineeringIntentRevision,
  type EngineeringIntentPayload,
  type EngineeringIntentRevisionReason,
} from "@planloop/shared-contracts";

// The local M2-C proposal is limited to these files. This list conveys no
// execution authority and is never consulted by Writer admission.
const DESKTOP_PROPOSAL_PATHS = [
  "apps/desktop-macos/Sources/PlanLoopDesktop/Services/DesktopIdentityLifecycleService.swift",
  "apps/desktop-macos/Sources/PlanLoopDesktop/Stores/DesktopStore.swift",
  "apps/desktop-macos/Sources/PlanLoopDesktop/Services/CloudDeviceClient.swift",
  "apps/desktop-macos/Tests/PlanLoopDesktopTests/DesktopIdentityLifecycleServiceTests.swift",
  "apps/desktop-macos/Tests/PlanLoopDesktopTests/DesktopStoreTests.swift",
].sort();

export interface LinkedIntentScopeProposalValidationInput {
  rootPayload: unknown;
  proposedPayload: unknown;
  rootPayloadDigest: string;
  goalVersion: { id: string; goalId: string; contractSchemaVersion: number; contractPayload: unknown; contractDigest: string };
  expectedGoalId: string;
  decision: { id: string; intentId: string; baseRevision: number; intentRevision: number; proposalDigest: string; frozenScopeDigest: string; disposition: string; promotionBasis: string | null; evidenceReferences: readonly string[]; decisionDigest: string; policyVersion: number };
  frozenScopeDigest: string;
  job: { id: string; intentId: string; intentRevisionId: string; goalId: string; goalVersionId: string; executionRunId: string | null; writerLeaseId: string | null };
  expectedJobId: string;
  expectedRunId: string | null;
  expectedWriterLeaseId: string | null;
}

export interface LinkedIntentScopeAmendmentEvidenceV1 {
  schema: "planloop.linked-intent-scope-amendment";
  version: 1;
  disposition: "PROPOSAL_ONLY";
  intentId: string;
  rootRevision: 2;
  rootRevisionId: string;
  rootPayloadDigest: string;
  proposedRevision: 3;
  proposedRevisionId: string;
  proposedPayloadDigest: string;
  goalId: string;
  goalVersionId: string;
  goalVersionDigest: string;
  decisionId: string;
  decisionDigest: string;
  jobId: string;
  jobIntentRevisionId: string;
  executionRunId: string | null;
  writerLeaseId: string | null;
  addedPaths: readonly string[];
  executionAuthority: false;
  amendmentDigest: string;
}

function requireMatch(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error(`Linked Intent scope proposal mismatch: ${field}`);
}

function digestContract(value: ReturnType<typeof engineeringIntentToGoalContractPayloadV2>): string {
  return createHash("sha256").update(canonicalGoalVersionBytes(value, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex");
}

/** Builds a canonical local Revision 3 proposal from a verified Revision 2
 * payload. It is a payload and digest only, with no persistence or authority. */
export function buildLinkedIntentScopeProposal(input: {
  rootPayload: unknown;
  revisionId: string;
  reason: EngineeringIntentRevisionReason;
}): { payload: EngineeringIntentPayload; payloadDigest: string } {
  const root = parseEngineeringIntentByVersion(input.rootPayload);
  requireMatch(root.state === "INTENT_READY" && root.revisionIdentity.revisionNumber === 2 && root.requestedPaths?.length, "root revision");
  const payload = parseEngineeringIntentByVersion({
    ...root,
    requestedPaths: [...new Set([...root.requestedPaths, ...DESKTOP_PROPOSAL_PATHS])],
    revisionIdentity: { revisionId: input.revisionId, revisionNumber: 3, reason: input.reason },
  });
  validateEngineeringIntentRevision(root, payload);
  return { payload, payloadDigest: engineeringIntentDigest(payload) };
}

/** Checks a local proposal against supplied readbacks. This function cannot
 * establish the authenticity of its inputs or issue an execution grant. */
export function validateLinkedIntentScopeProposal(input: LinkedIntentScopeProposalValidationInput) {
  const root = parseEngineeringIntentByVersion(input.rootPayload);
  const proposed = parseEngineeringIntentByVersion(input.proposedPayload);
  requireMatch(root.state === "INTENT_READY" && proposed.state === "INTENT_READY", "state");
  requireMatch(root.revisionIdentity.revisionNumber === 2 && proposed.revisionIdentity.revisionNumber === 3, "revision");
  validateEngineeringIntentRevision(root, proposed);
  requireMatch(engineeringIntentDigest(root) === input.rootPayloadDigest, "root digest");
  requireMatch(root.requestedPaths?.length, "root paths");
  const expectedPaths = [...new Set([...root.requestedPaths, ...DESKTOP_PROPOSAL_PATHS])].sort();
  requireMatch(isDeepStrictEqual(proposed.requestedPaths, expectedPaths), "requested paths");
  const { revisionIdentity: _rootRevision, requestedPaths: _rootPaths, ...rootSemantics } = root;
  const { revisionIdentity: _proposedRevision, requestedPaths: _proposedPaths, ...proposedSemantics } = proposed;
  requireMatch(isDeepStrictEqual(rootSemantics, proposedSemantics), "intent semantics");
  requireMatch(input.goalVersion.goalId === input.expectedGoalId && Boolean(input.expectedGoalId)
    && Boolean(input.goalVersion.id) && input.goalVersion.contractSchemaVersion === GOAL_CONTRACT_SCHEMA_VERSION_V2, "GoalVersion identity");
  const rootContract = engineeringIntentToGoalContractPayloadV2(root);
  const storedContract = parseGoalContractPayloadByVersion(input.goalVersion.contractPayload, input.goalVersion.contractSchemaVersion);
  requireMatch(digestContract(rootContract) === input.goalVersion.contractDigest
    && createHash("sha256").update(canonicalGoalVersionBytes(storedContract, GOAL_CONTRACT_SCHEMA_VERSION_V2)).digest("hex") === input.goalVersion.contractDigest, "GoalVersion digest");
  const { decision, job } = input;
  requireMatch(Boolean(decision.id) && decision.intentId === root.intentId && decision.baseRevision === 2 && decision.intentRevision === 3
    && decision.proposalDigest === engineeringIntentDigest(proposed)
    && /^[a-f0-9]{64}$/u.test(input.frozenScopeDigest) && decision.frozenScopeDigest === input.frozenScopeDigest
    && decision.disposition === "PROMOTE_REQUIRED_CHANGE"
    && ["NEW_EVIDENCE", "ACCEPTANCE_GAP", "MATERIAL_RISK", "MATERIAL_CONTRADICTION"].includes(decision.promotionBasis ?? "")
    && decision.evidenceReferences.length > 0 && /^[a-f0-9]{64}$/u.test(decision.decisionDigest)
    && decision.policyVersion === ENGINEERING_PROPOSAL_POLICY_VERSION, "proposal decision");
  requireMatch(Boolean(input.expectedJobId) && job.id === input.expectedJobId && job.intentId === root.intentId
    && job.intentRevisionId === root.revisionIdentity.revisionId && job.goalId === input.expectedGoalId
    && job.goalVersionId === input.goalVersion.id, "Job lineage");
  requireMatch(job.executionRunId === input.expectedRunId
    && job.writerLeaseId === input.expectedWriterLeaseId
    && (job.executionRunId === null ? job.writerLeaseId === null : Boolean(job.executionRunId && job.writerLeaseId)), "Run lineage");
  const rootPaths = new Set(root.requestedPaths);
  const addedPaths = DESKTOP_PROPOSAL_PATHS.filter(path => !rootPaths.has(path));
  const amendmentCore = {
    schema: "planloop.linked-intent-scope-amendment" as const,
    version: 1 as const,
    disposition: "PROPOSAL_ONLY" as const,
    intentId: root.intentId,
    rootRevision: 2 as const,
    rootRevisionId: root.revisionIdentity.revisionId,
    rootPayloadDigest: input.rootPayloadDigest,
    proposedRevision: 3 as const,
    proposedRevisionId: proposed.revisionIdentity.revisionId,
    proposedPayloadDigest: decision.proposalDigest,
    goalId: input.expectedGoalId,
    goalVersionId: input.goalVersion.id,
    goalVersionDigest: input.goalVersion.contractDigest,
    decisionId: decision.id,
    decisionDigest: decision.decisionDigest,
    jobId: job.id,
    jobIntentRevisionId: job.intentRevisionId,
    executionRunId: job.executionRunId,
    writerLeaseId: job.writerLeaseId,
    addedPaths,
    executionAuthority: false as const,
  };
  const amendment: LinkedIntentScopeAmendmentEvidenceV1 = {
    ...amendmentCore,
    amendmentDigest: createHash("sha256").update(canonicalJson(amendmentCore), "utf8").digest("hex"),
  };
  return { status: "VALIDATED_EVIDENCE_ONLY" as const, requestedPaths: addedPaths, executionAuthority: false as const, scopeAmendment: amendment };
}
