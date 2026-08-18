-- Governed Genesis admission durability. The coordinator records an existing
-- authority chain or creates the initial zero-to-one Goal,
-- ACTIVE GoalVersion, GoalRepoBinding, and session binding in this same
-- transaction; provider rows remain optional and are never fabricated.

CREATE TABLE "GenesisGuard" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "operationId" UUID NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GenesisGuard_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GenesisGuard_digest_check" CHECK ("requestDigest" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "GenesisGuard_operationId_key" ON "GenesisGuard"("operationId");
CREATE UNIQUE INDEX "GenesisGuard_workspace_repository_key" ON "GenesisGuard"("workspaceId", "repositoryId", "organizationId");
CREATE UNIQUE INDEX "GenesisGuard_id_scope_key" ON "GenesisGuard"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GenesisGuard_operation_scope_key" ON "GenesisGuard"("id", "organizationId", "workspaceId", "operationId");
CREATE INDEX "GenesisGuard_scope_created_idx" ON "GenesisGuard"("organizationId", "workspaceId", "createdAt");

ALTER TABLE "GenesisGuard"
  ADD CONSTRAINT "GenesisGuard_organization_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisGuard_workspace_scope_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisGuard_repository_scope_fkey"
    FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE UNIQUE INDEX "DeviceRepositoryLocation_genesis_scope_key"
  ON "DeviceRepositoryLocation"("id", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "locationRevision", "canonicalRepoPathHash", "observedAt");

CREATE UNIQUE INDEX "ProviderGoalBindingAttestationNonce_genesis_scope_key"
  ON "ProviderGoalBindingAttestationNonce"("organizationId", "workspaceId", "deviceId", "sessionId", "attestationId", "requestId", "nonce", "providerEvidenceDigest", "proofIssuedAt");

-- A zero-to-one Genesis uses a local PlanLoop reference until an external
-- provider Goal is actually observed. Existing provider-backed Goals retain
-- codexGoalId; the identity check prevents either value from being faked or
-- both values from being populated for one Goal.
ALTER TABLE "Goal" ALTER COLUMN "codexGoalId" DROP NOT NULL;
ALTER TABLE "Goal" ADD COLUMN "planloopGoalRef" TEXT;
CREATE UNIQUE INDEX "Goal_planloopGoalRef_key" ON "Goal"("planloopGoalRef");
ALTER TABLE "Goal"
  ADD CONSTRAINT "Goal_identity_check"
  CHECK (("codexGoalId" IS NOT NULL) <> ("planloopGoalRef" IS NOT NULL));

CREATE TABLE "GenesisBootstrap" (
  "id" UUID NOT NULL,
  "guardId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "sessionId" UUID NOT NULL,
  "sessionActiveGoalRef" TEXT NOT NULL,
  "deviceId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "goalVersion" INTEGER NOT NULL,
  "goalContractDigest" TEXT NOT NULL,
  "goalRepoBindingId" UUID NOT NULL,
  "authorityRevision" INTEGER NOT NULL,
  "canonicalRemoteIdentity" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "inheritedHead" TEXT NOT NULL,
  "inheritedStatusDigest" TEXT NOT NULL,
  "providerGoalId" TEXT,
  "providerThreadId" TEXT,
  "providerThreadBindingId" UUID,
  "providerAttestationId" UUID,
  "providerEvidenceDigest" TEXT,
  "deviceRepositoryLocationId" UUID NOT NULL,
  "deviceRepositoryLocationRevision" INTEGER NOT NULL,
  "deviceRepositoryPathDigest" TEXT NOT NULL,
  "deviceRepositoryObservedAt" TIMESTAMP(3) NOT NULL,
  "proofRequestId" UUID NOT NULL,
  "proofNonce" TEXT NOT NULL,
  "proofIssuedAt" TIMESTAMP(3) NOT NULL,
  "deviceProofDigest" TEXT NOT NULL,
  "operationId" UUID NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "resultDigest" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GenesisBootstrap_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GenesisBootstrap_status_check" CHECK ("status" = 'ACTIVE'),
  CONSTRAINT "GenesisBootstrap_revision_check" CHECK ("goalVersion" > 0 AND "authorityRevision" > 0 AND "deviceRepositoryLocationRevision" > 0),
  CONSTRAINT "GenesisBootstrap_digest_check" CHECK (
    "goalContractDigest" ~ '^[0-9a-f]{64}$' AND
    "inheritedStatusDigest" ~ '^[0-9a-f]{64}$' AND
    ("providerEvidenceDigest" IS NULL OR "providerEvidenceDigest" ~ '^[0-9a-f]{64}$') AND
    "deviceRepositoryPathDigest" ~ '^[0-9a-f]{64}$' AND
    "deviceProofDigest" ~ '^[0-9a-f]{64}$' AND
    "requestDigest" ~ '^[0-9a-f]{64}$' AND
    "resultDigest" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "GenesisBootstrap_text_check" CHECK (
    length(btrim("canonicalRemoteIdentity")) BETWEEN 1 AND 2048 AND
    length(btrim("branch")) BETWEEN 1 AND 255 AND
    length(btrim("inheritedHead")) BETWEEN 1 AND 256 AND
    length(btrim("sessionActiveGoalRef")) BETWEEN 1 AND 256 AND
    ("providerGoalId" IS NULL OR length(btrim("providerGoalId")) BETWEEN 1 AND 256) AND
    ("providerThreadId" IS NULL OR length(btrim("providerThreadId")) BETWEEN 1 AND 512) AND
    length(btrim("proofNonce")) BETWEEN 8 AND 256
  ),
  CONSTRAINT "GenesisBootstrap_provider_group_check" CHECK (
    ("providerGoalId" IS NULL AND "providerThreadId" IS NULL AND "providerThreadBindingId" IS NULL AND "providerAttestationId" IS NULL AND "providerEvidenceDigest" IS NULL) OR
    ("providerGoalId" IS NOT NULL AND "providerThreadId" IS NOT NULL AND "providerThreadBindingId" IS NOT NULL AND "providerAttestationId" IS NOT NULL AND "providerEvidenceDigest" IS NOT NULL)
  ),
  CONSTRAINT "GenesisBootstrap_proof_group_check" CHECK ("proofRequestId" IS NOT NULL AND "proofNonce" IS NOT NULL AND "proofIssuedAt" IS NOT NULL AND "deviceProofDigest" IS NOT NULL),
  CONSTRAINT "GenesisBootstrap_time_check" CHECK ("deviceRepositoryObservedAt" <= "proofIssuedAt" AND "proofIssuedAt" <= "createdAt" + INTERVAL '1 second')
);

CREATE UNIQUE INDEX "GenesisBootstrap_guard_key" ON "GenesisBootstrap"("guardId");
CREATE UNIQUE INDEX "GenesisBootstrap_operationId_key" ON "GenesisBootstrap"("operationId");
CREATE UNIQUE INDEX "GenesisBootstrap_workspace_repository_key" ON "GenesisBootstrap"("workspaceId", "repositoryId", "organizationId");
CREATE UNIQUE INDEX "GenesisBootstrap_id_scope_key" ON "GenesisBootstrap"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GenesisBootstrap_operation_scope_key" ON "GenesisBootstrap"("id", "organizationId", "workspaceId", "operationId");
CREATE UNIQUE INDEX "GenesisBootstrap_guard_operation_scope_key" ON "GenesisBootstrap"("guardId", "organizationId", "workspaceId", "operationId");
CREATE UNIQUE INDEX "GenesisBootstrap_actor_scope_key" ON "GenesisBootstrap"("id", "organizationId", "workspaceId", "operationId", "actorUserId");
CREATE UNIQUE INDEX "GenesisBootstrap_device_nonce_key" ON "GenesisBootstrap"("deviceId", "proofNonce") WHERE "proofNonce" IS NOT NULL;
CREATE INDEX "GenesisBootstrap_scope_created_idx" ON "GenesisBootstrap"("organizationId", "workspaceId", "createdAt");
CREATE INDEX "GenesisBootstrap_goal_version_idx" ON "GenesisBootstrap"("goalId", "goalVersionId");

ALTER TABLE "GenesisBootstrap"
  ADD CONSTRAINT "GenesisBootstrap_guard_scope_fkey"
    FOREIGN KEY ("guardId", "organizationId", "workspaceId", "operationId") REFERENCES "GenesisGuard"("id", "organizationId", "workspaceId", "operationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_organization_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_workspace_scope_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_repository_scope_fkey"
    FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_session_scope_fkey"
    FOREIGN KEY ("sessionId", "organizationId", "workspaceId") REFERENCES "ControlSession"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_device_scope_fkey"
    FOREIGN KEY ("deviceId", "organizationId", "workspaceId") REFERENCES "Device"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_membership_actor_scope_fkey"
    FOREIGN KEY ("membershipId", "workspaceId", "actorUserId") REFERENCES "Membership"("id", "workspaceId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_actor_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_goal_scope_fkey"
    FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_goal_version_snapshot_fkey"
    FOREIGN KEY ("goalVersionId", "organizationId", "workspaceId", "goalId", "goalVersion", "goalContractDigest") REFERENCES "GoalVersion"("id", "organizationId", "workspaceId", "goalId", "version", "contractDigest") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_binding_snapshot_fkey"
    FOREIGN KEY ("goalRepoBindingId", "organizationId", "workspaceId", "goalId", "goalVersionId", "goalVersion", "sessionId", "repositoryId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "authorityRevision") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId", "goalId", "goalVersionId", "goalVersion", "sessionId", "repositoryId", "canonicalRemoteIdentity", "branch", "inheritedHead", "inheritedStatusDigest", "authorityRevision") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_thread_snapshot_fkey"
    FOREIGN KEY ("providerThreadBindingId", "organizationId", "workspaceId", "goalId", "providerGoalId", "providerThreadId") REFERENCES "ProviderThreadBinding"("id", "organizationId", "workspaceId", "goalId", "providerGoalId", "providerThreadId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_attestation_snapshot_fkey"
    FOREIGN KEY ("providerAttestationId", "organizationId", "workspaceId", "deviceId", "sessionId", "providerEvidenceDigest") REFERENCES "ProviderGoalBindingAttestation"("id", "organizationId", "workspaceId", "deviceId", "sessionId", "providerEvidenceDigest") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_location_fkey"
    FOREIGN KEY ("deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "deviceRepositoryLocationRevision", "deviceRepositoryPathDigest", "deviceRepositoryObservedAt") REFERENCES "DeviceRepositoryLocation"("id", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "locationRevision", "canonicalRepoPathHash", "observedAt") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisBootstrap_proof_nonce_fkey"
    FOREIGN KEY ("organizationId", "workspaceId", "deviceId", "sessionId", "providerAttestationId", "proofRequestId", "proofNonce", "providerEvidenceDigest", "proofIssuedAt") REFERENCES "ProviderGoalBindingAttestationNonce"("organizationId", "workspaceId", "deviceId", "sessionId", "attestationId", "requestId", "nonce", "providerEvidenceDigest", "proofIssuedAt") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "GenesisAuditEvent" (
  "id" UUID NOT NULL,
  "genesisId" UUID NOT NULL,
  "guardId" UUID NOT NULL,
  "operationId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "requestDigest" TEXT NOT NULL,
  "payloadDigest" TEXT NOT NULL,
  "auditDigest" TEXT NOT NULL,
  "metadata" JSONB NOT NULL,
  "sequence" INTEGER NOT NULL DEFAULT 1,
  "previousDigest" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GenesisAuditEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GenesisAuditEvent_action_check" CHECK ("action" = 'GENESIS_ADMITTED' AND "sequence" = 1 AND "previousDigest" IS NULL),
  CONSTRAINT "GenesisAuditEvent_digest_check" CHECK (
    "requestDigest" ~ '^[0-9a-f]{64}$' AND
    "payloadDigest" ~ '^[0-9a-f]{64}$' AND
    "auditDigest" ~ '^[0-9a-f]{64}$'
  )
);

CREATE UNIQUE INDEX "GenesisAuditEvent_genesis_key" ON "GenesisAuditEvent"("genesisId");
CREATE UNIQUE INDEX "GenesisAuditEvent_genesis_actor_scope_key" ON "GenesisAuditEvent"("genesisId", "organizationId", "workspaceId", "operationId", "actorUserId");
CREATE UNIQUE INDEX "GenesisAuditEvent_guard_key" ON "GenesisAuditEvent"("guardId");
CREATE UNIQUE INDEX "GenesisAuditEvent_operationId_key" ON "GenesisAuditEvent"("operationId");
CREATE UNIQUE INDEX "GenesisAuditEvent_id_scope_key" ON "GenesisAuditEvent"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GenesisAuditEvent_genesis_operation_scope_key" ON "GenesisAuditEvent"("genesisId", "organizationId", "workspaceId", "operationId");
CREATE UNIQUE INDEX "GenesisAuditEvent_guard_operation_scope_key" ON "GenesisAuditEvent"("guardId", "organizationId", "workspaceId", "operationId");
CREATE INDEX "GenesisAuditEvent_scope_created_idx" ON "GenesisAuditEvent"("organizationId", "workspaceId", "createdAt");

ALTER TABLE "GenesisAuditEvent"
  ADD CONSTRAINT "GenesisAuditEvent_organization_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisAuditEvent_workspace_scope_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisAuditEvent_actor_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisAuditEvent_genesis_scope_fkey"
    FOREIGN KEY ("genesisId", "organizationId", "workspaceId", "operationId", "actorUserId") REFERENCES "GenesisBootstrap"("id", "organizationId", "workspaceId", "operationId", "actorUserId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "GenesisAuditEvent_guard_scope_fkey"
    FOREIGN KEY ("guardId", "organizationId", "workspaceId", "operationId") REFERENCES "GenesisGuard"("id", "organizationId", "workspaceId", "operationId") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION "reject_genesis_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is immutable', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "GenesisGuard_immutable"
BEFORE UPDATE OR DELETE ON "GenesisGuard"
FOR EACH ROW EXECUTE FUNCTION "reject_genesis_mutation"();

CREATE TRIGGER "GenesisBootstrap_immutable"
BEFORE UPDATE OR DELETE ON "GenesisBootstrap"
FOR EACH ROW EXECUTE FUNCTION "reject_genesis_mutation"();

CREATE TRIGGER "GenesisAuditEvent_immutable"
BEFORE UPDATE OR DELETE ON "GenesisAuditEvent"
FOR EACH ROW EXECUTE FUNCTION "reject_genesis_mutation"();
