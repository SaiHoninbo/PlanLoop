-- Durable, authority-scoped one-shot ledger for video-understanding requests.
-- This migration is forward-only. It does not drop, truncate, or rewrite existing data.

CREATE TYPE "VideoRequestLedgerStatus" AS ENUM ('RESERVED', 'CONSUMED', 'FAILED', 'REVOKED');

CREATE TABLE "VideoRequestLedger" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "capabilityId" UUID NOT NULL,
  "capabilityDigest" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "repositoryId" UUID NOT NULL,
  "goalRepoBindingId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "authorityRevision" INTEGER NOT NULL,
  "status" "VideoRequestLedgerStatus" NOT NULL DEFAULT 'RESERVED',
  "outcome" TEXT,
  "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consumedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "VideoRequestLedger_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "VideoRequestLedger_capability_digest_check" CHECK ("capabilityDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "VideoRequestLedger_request_digest_check" CHECK ("requestDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "VideoRequestLedger_revision_check" CHECK ("authorityRevision" > 0),
  CONSTRAINT "VideoRequestLedger_expiry_check" CHECK ("expiresAt" > "reservedAt"),
  CONSTRAINT "VideoRequestLedger_state_check" CHECK (
    ("status" = 'RESERVED' AND "consumedAt" IS NULL AND "revokedAt" IS NULL AND "outcome" IS NULL)
    OR ("status" = 'CONSUMED' AND "consumedAt" IS NOT NULL AND "revokedAt" IS NULL AND "outcome" IS NOT NULL)
    OR ("status" = 'FAILED' AND "consumedAt" IS NOT NULL AND "revokedAt" IS NULL AND "outcome" IS NOT NULL)
    OR ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL AND "consumedAt" IS NULL AND "outcome" IS NULL)
  ),
  CONSTRAINT "VideoRequestLedger_outcome_check" CHECK ("outcome" IS NULL OR length(btrim("outcome")) BETWEEN 1 AND 256)
);

CREATE UNIQUE INDEX "VideoRequestLedger_capability_key" ON "VideoRequestLedger"("capabilityId");
CREATE UNIQUE INDEX "VideoRequestLedger_capability_request_key" ON "VideoRequestLedger"("capabilityId", "requestDigest");
CREATE UNIQUE INDEX "VideoRequestLedger_capability_digest_key" ON "VideoRequestLedger"("capabilityDigest");
CREATE INDEX "VideoRequestLedger_workspace_status_expiry_idx" ON "VideoRequestLedger"("workspaceId", "status", "expiresAt");
CREATE INDEX "VideoRequestLedger_request_digest_idx" ON "VideoRequestLedger"("requestDigest");

ALTER TABLE "VideoRequestLedger"
  ADD CONSTRAINT "VideoRequestLedger_organization_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "VideoRequestLedger_workspace_scope_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "VideoRequestLedger_capability_fkey"
    FOREIGN KEY ("capabilityId") REFERENCES "ReadonlyCapability"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "VideoRequestLedger_repository_scope_fkey"
    FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "VideoRequestLedger_binding_scope_fkey"
    FOREIGN KEY ("goalRepoBindingId", "organizationId", "workspaceId") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "VideoRequestLedger_goal_scope_fkey"
    FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "VideoRequestLedger_goal_version_scope_fkey"
    FOREIGN KEY ("goalVersionId", "organizationId", "workspaceId") REFERENCES "GoalVersion"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;
