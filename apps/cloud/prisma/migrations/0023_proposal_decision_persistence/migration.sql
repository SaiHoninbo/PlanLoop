-- Durable, append-only proposal decision metadata for Anti-Plan-Echo.
-- This migration stores deterministic policy facts only: no proposal prose,
-- model reasoning, historical backfill, Goal authority, or generic write path.

CREATE TABLE "EngineeringProposalDecision" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "intentId" TEXT NOT NULL,
  "intentRevision" INTEGER NOT NULL,
  "baseRevision" INTEGER NOT NULL,
  "proposalDigest" TEXT NOT NULL,
  "frozenScopeDigest" TEXT NOT NULL,
  "decisionDigest" TEXT NOT NULL,
  "disposition" TEXT NOT NULL,
  "promotionBasis" TEXT,
  "evidenceReferences" JSONB NOT NULL,
  "policyVersion" INTEGER NOT NULL DEFAULT 1,
  "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EngineeringProposalDecision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EngineeringProposalDecision_revision_check" CHECK ("intentRevision" > 0),
  CONSTRAINT "EngineeringProposalDecision_base_revision_check" CHECK ("baseRevision" > 0 AND "intentRevision" = "baseRevision" + 1),
  CONSTRAINT "EngineeringProposalDecision_policy_version_check" CHECK ("policyVersion" = 1),
  CONSTRAINT "EngineeringProposalDecision_digest_check" CHECK ("proposalDigest" ~ '^[0-9a-f]{64}$' AND "frozenScopeDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "EngineeringProposalDecision_disposition_check" CHECK ("disposition" IN ('ECHO_NO_CHANGE', 'KEEP_AS_DISCOVERY', 'KEEP_AS_OPTIONAL', 'PROMOTE_REQUIRED_CHANGE', 'PM_DECISION_REQUIRED')),
  CONSTRAINT "EngineeringProposalDecision_promotion_basis_check" CHECK ("promotionBasis" IS NULL OR "promotionBasis" IN ('NEW_EVIDENCE', 'MATERIAL_CONTRADICTION', 'ACCEPTANCE_GAP', 'MATERIAL_RISK')),
  CONSTRAINT "EngineeringProposalDecision_evidence_references_check" CHECK (jsonb_typeof("evidenceReferences") = 'array'),
  CONSTRAINT "EngineeringProposalDecision_organization_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringProposalDecision_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "EngineeringProposalDecision_intent_scope_fk" FOREIGN KEY ("intentId", "organizationId", "workspaceId") REFERENCES "EngineeringIntent"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "EngineeringProposalDecision_id_scope_key"
  ON "EngineeringProposalDecision"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "EngineeringProposalDecision_identity_key"
  ON "EngineeringProposalDecision"("intentId", "baseRevision", "proposalDigest", "frozenScopeDigest", "decisionDigest", "policyVersion");
CREATE INDEX "EngineeringProposalDecision_intent_revision_idx"
  ON "EngineeringProposalDecision"("organizationId", "workspaceId", "intentId", "intentRevision");

ALTER TABLE "EngineeringIntentRevision"
  ADD COLUMN "proposalDecisionId" UUID;

ALTER TABLE "EngineeringIntent"
  ADD COLUMN "frozenScopeDigest" TEXT;
CREATE UNIQUE INDEX "EngineeringIntentRevision_proposal_decision_id_key"
  ON "EngineeringIntentRevision"("proposalDecisionId");
ALTER TABLE "EngineeringIntentRevision"
  ADD CONSTRAINT "EngineeringIntentRevision_proposal_decision_fk"
  FOREIGN KEY ("proposalDecisionId") REFERENCES "EngineeringProposalDecision"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE OR REPLACE FUNCTION "planloop_reject_engineering_proposal_decision_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'EngineeringProposalDecision is append-only';
END;
$$;

CREATE TRIGGER "EngineeringProposalDecision_immutable"
BEFORE UPDATE OR DELETE ON "EngineeringProposalDecision"
FOR EACH ROW EXECUTE FUNCTION "planloop_reject_engineering_proposal_decision_mutation"();
