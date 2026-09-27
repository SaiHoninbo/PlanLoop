-- Additive semantic convergence core.
-- V1/V2 contract payloads are not rewritten. This migration stores only
-- bounded claim/evidence metadata and Goal-scoped resource attribution.

ALTER TABLE "Goal" ADD COLUMN "semanticRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Goal" ADD CONSTRAINT "Goal_semantic_revision_check" CHECK ("semanticRevision" >= 0);

CREATE TABLE "Claim" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "claimKey" TEXT NOT NULL,
  "proposition" TEXT NOT NULL,
  "scope" JSONB NOT NULL,
  "required" BOOLEAN NOT NULL DEFAULT true,
  "criticality" TEXT NOT NULL,
  "applicability" TEXT NOT NULL,
  "epistemicState" TEXT NOT NULL DEFAULT 'UNVERIFIED',
  "sourceV1State" TEXT,
  "classificationReason" TEXT NOT NULL DEFAULT 'NONE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Claim_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Claim_criticality_check" CHECK ("criticality" IN ('CRITICAL', 'REQUIRED', 'OPTIONAL')),
  CONSTRAINT "Claim_applicability_check" CHECK ("applicability" IN ('APPLICABLE', 'NOT_APPLICABLE')),
  CONSTRAINT "Claim_epistemic_state_check" CHECK ("epistemicState" IN ('UNVERIFIED', 'SUPPORTED', 'CONTRADICTED')),
  CONSTRAINT "Claim_scope_check" CHECK (jsonb_typeof("scope") IN ('object', 'array')),
  CONSTRAINT "Claim_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT,
  CONSTRAINT "Claim_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT,
  CONSTRAINT "Claim_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "Claim_id_scope_key" ON "Claim"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "Claim_goal_claim_key" ON "Claim"("goalId", "claimKey");
CREATE INDEX "Claim_scope_applicability_idx" ON "Claim"("organizationId", "workspaceId", "goalId", "applicability");
CREATE INDEX "Claim_goal_state_idx" ON "Claim"("goalId", "epistemicState");

CREATE TABLE "EvidenceItem" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "evidenceClass" TEXT NOT NULL,
  "payloadDigest" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "freshnessExpiresAt" TIMESTAMP(3),
  "provenance" JSONB NOT NULL,
  "scope" JSONB NOT NULL,
  "sourceRef" TEXT,
  "artifactRefs" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EvidenceItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EvidenceItem_digest_check" CHECK ("payloadDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "EvidenceItem_artifacts_check" CHECK (jsonb_typeof("artifactRefs") = 'array'),
  CONSTRAINT "EvidenceItem_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT,
  CONSTRAINT "EvidenceItem_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT,
  CONSTRAINT "EvidenceItem_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "EvidenceItem_id_scope_key" ON "EvidenceItem"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "EvidenceItem_goal_digest_class_key" ON "EvidenceItem"("goalId", "payloadDigest", "evidenceClass");
CREATE INDEX "EvidenceItem_goal_observed_idx" ON "EvidenceItem"("goalId", "observedAt");
CREATE INDEX "EvidenceItem_goal_freshness_idx" ON "EvidenceItem"("goalId", "freshnessExpiresAt");

CREATE TABLE "Verification" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "claimId" UUID NOT NULL,
  "epistemicState" TEXT NOT NULL,
  "classificationReason" TEXT NOT NULL DEFAULT 'NONE',
  "sourceV1State" TEXT,
  "evidenceItemIds" JSONB NOT NULL,
  "evaluatedAt" TIMESTAMP(3) NOT NULL,
  "verifierId" TEXT,
  "verifierVersion" TEXT,
  "independent" BOOLEAN NOT NULL DEFAULT false,
  "complete" BOOLEAN NOT NULL DEFAULT false,
  "fresh" BOOLEAN NOT NULL DEFAULT true,
  "obligationIds" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Verification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Verification_epistemic_state_check" CHECK ("epistemicState" IN ('UNVERIFIED', 'SUPPORTED', 'CONTRADICTED')),
  CONSTRAINT "Verification_evidence_ids_check" CHECK (jsonb_typeof("evidenceItemIds") = 'array'),
  CONSTRAINT "Verification_obligation_ids_check" CHECK (jsonb_typeof("obligationIds") = 'array'),
  CONSTRAINT "Verification_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT,
  CONSTRAINT "Verification_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT,
  CONSTRAINT "Verification_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT,
  CONSTRAINT "Verification_claim_scope_fk" FOREIGN KEY ("claimId", "organizationId", "workspaceId") REFERENCES "Claim"("id", "organizationId", "workspaceId") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "Verification_id_scope_key" ON "Verification"("id", "organizationId", "workspaceId");
CREATE INDEX "Verification_goal_claim_evaluated_idx" ON "Verification"("goalId", "claimId", "evaluatedAt");

CREATE TABLE "ClaimEvidenceEdge" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "claimId" UUID NOT NULL,
  "evidenceItemId" UUID NOT NULL,
  "relation" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ClaimEvidenceEdge_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClaimEvidenceEdge_relation_check" CHECK ("relation" IN ('SUPPORTS', 'CONTRADICTS', 'SATISFIES')),
  CONSTRAINT "ClaimEvidenceEdge_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT,
  CONSTRAINT "ClaimEvidenceEdge_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT,
  CONSTRAINT "ClaimEvidenceEdge_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT,
  CONSTRAINT "ClaimEvidenceEdge_claim_scope_fk" FOREIGN KEY ("claimId", "organizationId", "workspaceId") REFERENCES "Claim"("id", "organizationId", "workspaceId") ON DELETE RESTRICT,
  CONSTRAINT "ClaimEvidenceEdge_evidence_scope_fk" FOREIGN KEY ("evidenceItemId", "organizationId", "workspaceId") REFERENCES "EvidenceItem"("id", "organizationId", "workspaceId") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "ClaimEvidenceEdge_identity_key" ON "ClaimEvidenceEdge"("claimId", "evidenceItemId", "relation");
CREATE INDEX "ClaimEvidenceEdge_goal_claim_idx" ON "ClaimEvidenceEdge"("goalId", "claimId");
CREATE INDEX "ClaimEvidenceEdge_goal_evidence_idx" ON "ClaimEvidenceEdge"("goalId", "evidenceItemId");

CREATE TABLE "ResourceLedgerEntry" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "operation" TEXT NOT NULL,
  "resourceType" TEXT NOT NULL,
  "quantity" DOUBLE PRECISION NOT NULL,
  "unit" TEXT NOT NULL,
  "attributionRef" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "metadata" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ResourceLedgerEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ResourceLedgerEntry_operation_check" CHECK ("operation" IN ('RESERVE', 'CONSUME', 'RELEASE', 'ADJUST')),
  CONSTRAINT "ResourceLedgerEntry_resource_type_check" CHECK ("resourceType" IN ('COMPUTE', 'TOKEN', 'COST_ATTRIBUTION', 'MONEY', 'TOOL_CALL', 'HUMAN_ATTENTION', 'VERIFICATION')),
  CONSTRAINT "ResourceLedgerEntry_quantity_check" CHECK ("quantity" <> 0),
  CONSTRAINT "ResourceLedgerEntry_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT,
  CONSTRAINT "ResourceLedgerEntry_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT,
  CONSTRAINT "ResourceLedgerEntry_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "ResourceLedgerEntry_goal_idempotency_key" ON "ResourceLedgerEntry"("goalId", "idempotencyKey");
CREATE INDEX "ResourceLedgerEntry_scope_resource_time_idx" ON "ResourceLedgerEntry"("organizationId", "workspaceId", "goalId", "resourceType", "occurredAt");

CREATE OR REPLACE FUNCTION "planloop_reject_semantic_append_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'semantic evidence and resource ledger rows are append-only';
END;
$$;

CREATE TRIGGER "Verification_immutable_guard"
BEFORE UPDATE OR DELETE ON "Verification"
FOR EACH ROW EXECUTE FUNCTION "planloop_reject_semantic_append_mutation"();
CREATE TRIGGER "ClaimEvidenceEdge_immutable_guard"
BEFORE UPDATE OR DELETE ON "ClaimEvidenceEdge"
FOR EACH ROW EXECUTE FUNCTION "planloop_reject_semantic_append_mutation"();
CREATE TRIGGER "ResourceLedgerEntry_immutable_guard"
BEFORE UPDATE OR DELETE ON "ResourceLedgerEntry"
FOR EACH ROW EXECUTE FUNCTION "planloop_reject_semantic_append_mutation"();
