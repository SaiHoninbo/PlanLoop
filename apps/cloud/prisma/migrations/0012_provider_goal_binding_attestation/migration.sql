-- Immutable device-attested provider Goal observations bound to the exact current PlanLoop authority snapshot.
-- This migration is forward-only and intentionally leaves migrations 0008 through 0011 unchanged.

CREATE UNIQUE INDEX "Membership_attestation_identity_key"
  ON "Membership"("id", "workspaceId", "userId");

CREATE UNIQUE INDEX "GoalVersion_attestation_identity_key"
  ON "GoalVersion"("id", "organizationId", "workspaceId", "goalId", "version", "contractDigest");

CREATE UNIQUE INDEX "GoalRepoBinding_attestation_identity_key"
  ON "GoalRepoBinding"(
    "id",
    "organizationId",
    "workspaceId",
    "goalId",
    "goalVersionId",
    "goalVersion",
    "sessionId",
    "repositoryId",
    "canonicalRemoteIdentity",
    "branch",
    "inheritedHead",
    "inheritedStatusDigest",
    "authorityRevision"
  );

CREATE UNIQUE INDEX "ProviderThreadBinding_attestation_identity_key"
  ON "ProviderThreadBinding"(
    "id",
    "organizationId",
    "workspaceId",
    "goalId",
    "providerGoalId",
    "providerThreadId"
  );

CREATE TABLE "ProviderGoalBindingAttestation" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "goalRepoBindingId" UUID NOT NULL,
  "providerThreadBindingId" UUID NOT NULL,
  "sessionId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "goalVersion" INTEGER NOT NULL,
  "goalContractDigest" TEXT NOT NULL,
  "providerGoalId" TEXT NOT NULL,
  "providerThreadId" TEXT NOT NULL,
  "objective" TEXT NOT NULL,
  "observedState" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "providerEvidenceDigest" TEXT NOT NULL,
  "canonicalRemoteIdentity" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "inheritedHead" TEXT NOT NULL,
  "inheritedStatusDigest" TEXT NOT NULL,
  "authorityRevision" INTEGER NOT NULL,
  "deviceRepositoryLocationId" UUID NOT NULL,
  "deviceRepositoryLocationRevision" INTEGER NOT NULL,
  "deviceRepositoryPathDigest" TEXT NOT NULL,
  "deviceRepositoryObservedAt" TIMESTAMP(3) NOT NULL,
  "provenanceKind" TEXT NOT NULL,
  "proofRequestId" UUID NOT NULL,
  "proofIssuedAt" TIMESTAMP(3) NOT NULL,
  "deviceProofDigest" TEXT NOT NULL,
  "attestedByUserId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProviderGoalBindingAttestation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProviderGoalBindingAttestation_active_state_check" CHECK ("observedState" = 'ACTIVE'),
  CONSTRAINT "ProviderGoalBindingAttestation_provenance_check" CHECK ("provenanceKind" = 'DEVICE_ATTESTED_PROVIDER_OBSERVATION'),
  CONSTRAINT "ProviderGoalBindingAttestation_expiry_check" CHECK ("expiresAt" = "observedAt" + INTERVAL '10 minutes'),
  CONSTRAINT "ProviderGoalBindingAttestation_revision_check" CHECK (
    "authorityRevision" > 0 AND
    "goalVersion" > 0 AND
    "deviceRepositoryLocationRevision" > 0
  ),
  CONSTRAINT "ProviderGoalBindingAttestation_digest_check" CHECK (
    "providerEvidenceDigest" ~ '^[0-9a-f]{64}$' AND
    "goalContractDigest" ~ '^[0-9a-f]{64}$' AND
    "inheritedStatusDigest" ~ '^[0-9a-f]{64}$' AND
    "deviceRepositoryPathDigest" ~ '^[0-9a-f]{64}$' AND
    "deviceProofDigest" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "ProviderGoalBindingAttestation_time_check" CHECK (
    "observedAt" <= "proofIssuedAt" AND
    "proofIssuedAt" <= "createdAt" + INTERVAL '1 second'
  ),
  CONSTRAINT "ProviderGoalBindingAttestation_text_check" CHECK (
    length(btrim("providerGoalId")) > 0 AND
    length(btrim("providerThreadId")) > 0 AND
    length(btrim("objective")) > 0 AND
    length(btrim("canonicalRemoteIdentity")) > 0 AND
    length(btrim("branch")) > 0 AND
    length(btrim("inheritedHead")) > 0
  )
);

CREATE UNIQUE INDEX "ProviderGoalBindingAttestation_id_scope_key"
  ON "ProviderGoalBindingAttestation"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "ProviderGoalBindingAttestation_nonce_identity_key"
  ON "ProviderGoalBindingAttestation"("id", "organizationId", "workspaceId", "deviceId", "sessionId", "proofRequestId", "providerEvidenceDigest");
CREATE UNIQUE INDEX "ProviderGoalBindingAttestation_proof_ledger_identity_key"
  ON "ProviderGoalBindingAttestation"("id", "organizationId", "workspaceId", "deviceId", "sessionId", "providerEvidenceDigest");
CREATE UNIQUE INDEX "ProviderGoalBindingAttestation_binding_evidence_key"
  ON "ProviderGoalBindingAttestation"("goalRepoBindingId", "providerEvidenceDigest");
CREATE UNIQUE INDEX "ProviderGoalBindingAttestation_device_request_key"
  ON "ProviderGoalBindingAttestation"("deviceId", "proofRequestId");
CREATE INDEX "ProviderGoalBindingAttestation_binding_expiry_idx"
  ON "ProviderGoalBindingAttestation"("goalRepoBindingId", "expiresAt" DESC);
CREATE INDEX "ProviderGoalBindingAttestation_provider_expiry_idx"
  ON "ProviderGoalBindingAttestation"("providerGoalId", "providerThreadId", "expiresAt" DESC);

ALTER TABLE "ProviderGoalBindingAttestation"
  ADD CONSTRAINT "ProviderGoalBindingAttestation_organization_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_workspace_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_goal_fkey"
    FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_session_fkey"
    FOREIGN KEY ("sessionId", "organizationId", "workspaceId") REFERENCES "ControlSession"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_device_fkey"
    FOREIGN KEY ("deviceId", "organizationId", "workspaceId") REFERENCES "Device"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_membership_fkey"
    FOREIGN KEY ("membershipId", "workspaceId", "attestedByUserId") REFERENCES "Membership"("id", "workspaceId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_repository_fkey"
    FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_actor_fkey"
    FOREIGN KEY ("attestedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_binding_snapshot_fkey"
    FOREIGN KEY (
      "goalRepoBindingId",
      "organizationId",
      "workspaceId",
      "goalId",
      "goalVersionId",
      "goalVersion",
      "sessionId",
      "repositoryId",
      "canonicalRemoteIdentity",
      "branch",
      "inheritedHead",
      "inheritedStatusDigest",
      "authorityRevision"
    ) REFERENCES "GoalRepoBinding"(
      "id",
      "organizationId",
      "workspaceId",
      "goalId",
      "goalVersionId",
      "goalVersion",
      "sessionId",
      "repositoryId",
      "canonicalRemoteIdentity",
      "branch",
      "inheritedHead",
      "inheritedStatusDigest",
      "authorityRevision"
    ) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_thread_snapshot_fkey"
    FOREIGN KEY (
      "providerThreadBindingId",
      "organizationId",
      "workspaceId",
      "goalId",
      "providerGoalId",
      "providerThreadId"
    ) REFERENCES "ProviderThreadBinding"(
      "id",
      "organizationId",
      "workspaceId",
      "goalId",
      "providerGoalId",
      "providerThreadId"
    ) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_goal_version_snapshot_fkey"
    FOREIGN KEY (
      "goalVersionId",
      "organizationId",
      "workspaceId",
      "goalId",
      "goalVersion",
      "goalContractDigest"
    ) REFERENCES "GoalVersion"(
      "id",
      "organizationId",
      "workspaceId",
      "goalId",
      "version",
      "contractDigest"
    ) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestation_repository_location_fkey"
    FOREIGN KEY ("deviceRepositoryLocationId") REFERENCES "DeviceRepositoryLocation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "ProviderGoalBindingAttestationNonce" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "sessionId" UUID NOT NULL,
  "attestationId" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "nonce" TEXT NOT NULL,
  "providerEvidenceDigest" TEXT NOT NULL,
  "proofIssuedAt" TIMESTAMP(3) NOT NULL,
  "retentionExpiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProviderGoalBindingAttestationNonce_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProviderGoalBindingAttestationNonce_retention_check" CHECK ("retentionExpiresAt" = "proofIssuedAt" + INTERVAL '15 minutes'),
  CONSTRAINT "ProviderGoalBindingAttestationNonce_digest_check" CHECK ("providerEvidenceDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "ProviderGoalBindingAttestationNonce_text_check" CHECK (length(btrim("nonce")) BETWEEN 8 AND 256)
);

CREATE UNIQUE INDEX "ProviderGoalBindingAttestationNonce_device_nonce_key"
  ON "ProviderGoalBindingAttestationNonce"("deviceId", "nonce");
CREATE UNIQUE INDEX "ProviderGoalBindingAttestationNonce_device_request_key"
  ON "ProviderGoalBindingAttestationNonce"("deviceId", "requestId");
CREATE INDEX "ProviderGoalBindingAttestationNonce_retention_idx"
  ON "ProviderGoalBindingAttestationNonce"("retentionExpiresAt");
CREATE INDEX "ProviderGoalBindingAttestationNonce_session_created_idx"
  ON "ProviderGoalBindingAttestationNonce"("sessionId", "createdAt");

ALTER TABLE "ProviderGoalBindingAttestationNonce"
  ADD CONSTRAINT "ProviderGoalBindingAttestationNonce_organization_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestationNonce_workspace_fkey"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestationNonce_device_fkey"
    FOREIGN KEY ("deviceId", "organizationId", "workspaceId") REFERENCES "Device"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestationNonce_session_fkey"
    FOREIGN KEY ("sessionId", "organizationId", "workspaceId") REFERENCES "ControlSession"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "ProviderGoalBindingAttestationNonce_attestation_fkey"
    FOREIGN KEY (
      "attestationId",
      "organizationId",
      "workspaceId",
      "deviceId",
      "sessionId",
      "providerEvidenceDigest"
    ) REFERENCES "ProviderGoalBindingAttestation"(
      "id",
      "organizationId",
      "workspaceId",
      "deviceId",
      "sessionId",
      "providerEvidenceDigest"
    ) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION "reject_provider_goal_binding_attestation_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is immutable', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "ProviderGoalBindingAttestation_immutable"
BEFORE UPDATE OR DELETE ON "ProviderGoalBindingAttestation"
FOR EACH ROW EXECUTE FUNCTION "reject_provider_goal_binding_attestation_mutation"();

CREATE TRIGGER "ProviderGoalBindingAttestationNonce_immutable"
BEFORE UPDATE OR DELETE ON "ProviderGoalBindingAttestationNonce"
FOR EACH ROW EXECUTE FUNCTION "reject_provider_goal_binding_attestation_mutation"();
