-- Forward-only Cloud acceptance/lifecycle closeout authority.
-- This migration stores bounded signed attestation metadata and digests only;
-- it never reads or stores local filesystem roots, source bytes, patches, or secrets.

CREATE UNIQUE INDEX "DeviceRepositoryLocation_id_scope_key" ON "DeviceRepositoryLocation"("id", "organizationId", "workspaceId");

CREATE TABLE "GoalLifecycleCloseout" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "goalId" UUID NOT NULL,
  "dispositionId" UUID NOT NULL,
  "providerGoalId" TEXT NOT NULL,
  "providerThreadId" TEXT NOT NULL,
  "providerAttestationId" UUID NOT NULL,
  "providerEvidenceDigest" TEXT NOT NULL,
  "finalObservedProviderState" TEXT NOT NULL,
  "closeoutMode" TEXT NOT NULL,
  "acceptedCandidateDiffSha256" TEXT NOT NULL,
  "acceptedCandidateEscrowDigest" TEXT,
  "candidateIdentityPreserved" BOOLEAN NOT NULL,
  "candidateBytesPreserved" TEXT NOT NULL,
  "custodyVerificationMethod" TEXT NOT NULL,
  "rewritten" BOOLEAN NOT NULL,
  "planloopClosed" BOOLEAN NOT NULL,
  "baselineCommit" TEXT NOT NULL,
  "changedPathsDigest" TEXT NOT NULL,
  "sessionId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "goalRepoBindingId" UUID NOT NULL,
  "goalVersionId" UUID NOT NULL,
  "goalVersion" INTEGER NOT NULL,
  "goalContractDigest" TEXT NOT NULL,
  "authorityRevision" INTEGER NOT NULL,
  "canonicalRemoteIdentity" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "inheritedHead" TEXT NOT NULL,
  "inheritedStatusDigest" TEXT NOT NULL,
  "deviceRepositoryLocationId" UUID NOT NULL,
  "deviceRepositoryLocationRevision" INTEGER NOT NULL,
  "deviceRepositoryPathDigest" TEXT NOT NULL,
  "deviceRepositoryObservedAt" TIMESTAMP(3) NOT NULL,
  "proofRequestId" UUID NOT NULL,
  "proofNonce" TEXT NOT NULL,
  "proofIssuedAt" TIMESTAMP(3) NOT NULL,
  "attestationExpiresAt" TIMESTAMP(3) NOT NULL,
  "providerAttestationExpiresAt" TIMESTAMP(3) NOT NULL,
  "deviceProofDigest" TEXT NOT NULL,
  "closeoutActorUserId" UUID NOT NULL,
  "closeoutIdempotencyKey" TEXT NOT NULL,
  "closeoutRequestDigest" TEXT NOT NULL,
  "closeoutAttestationDigest" TEXT NOT NULL,
  "closedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GoalLifecycleCloseout_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GoalLifecycleCloseout_state_check" CHECK (
    "finalObservedProviderState" = 'BLOCKED'
    AND "rewritten" = false
    AND "planloopClosed" = true
    AND "candidateIdentityPreserved" = true
  ),
  CONSTRAINT "GoalLifecycleCloseout_mode_check" CHECK ("closeoutMode" IN ('NATIVE_CODEX_GOAL_CLOSEOUT', 'ADMINISTRATIVE_EXTERNAL_LIFECYCLE_RECOVERY')),
  CONSTRAINT "GoalLifecycleCloseout_custody_method_check" CHECK ("custodyVerificationMethod" = 'ENROLLED_DEVICE_ESCROW_ATTESTATION_V1'),
  CONSTRAINT "GoalLifecycleCloseout_custody_digest_check" CHECK (
    ("candidateBytesPreserved" = 'VERIFIED' AND "acceptedCandidateEscrowDigest" IS NOT NULL)
    OR ("candidateBytesPreserved" = 'NOT_PROVEN' AND "acceptedCandidateEscrowDigest" IS NULL)
  ),
  CONSTRAINT "GoalLifecycleCloseout_digest_check" CHECK (
    "acceptedCandidateDiffSha256" ~ '^[0-9a-f]{64}$'
    AND ("acceptedCandidateEscrowDigest" IS NULL OR "acceptedCandidateEscrowDigest" ~ '^[0-9a-f]{64}$')
    AND "changedPathsDigest" ~ '^[0-9a-f]{64}$'
    AND "goalContractDigest" ~ '^[0-9a-f]{64}$'
    AND "inheritedStatusDigest" ~ '^[0-9a-f]{64}$'
    AND "deviceRepositoryPathDigest" ~ '^[0-9a-f]{64}$'
    AND "deviceProofDigest" ~ '^[0-9a-f]{64}$'
    AND "providerEvidenceDigest" ~ '^[0-9a-f]{64}$'
    AND "closeoutRequestDigest" ~ '^[0-9a-f]{64}$'
    AND "closeoutAttestationDigest" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "GoalLifecycleCloseout_commit_check" CHECK ("baselineCommit" ~ '^[0-9a-f]{40}$' OR "baselineCommit" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "GoalLifecycleCloseout_revision_check" CHECK ("goalVersion" > 0 AND "authorityRevision" > 0 AND "deviceRepositoryLocationRevision" > 0),
  CONSTRAINT "GoalLifecycleCloseout_expiry_check" CHECK ("attestationExpiresAt" > "proofIssuedAt"),
  CONSTRAINT "GoalLifecycleCloseout_ttl_check" CHECK ("attestationExpiresAt" <= "proofIssuedAt" + INTERVAL '5 minutes'),
  CONSTRAINT "GoalLifecycleCloseout_scope_fk" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_workspace_scope_fk" FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_goal_scope_fk" FOREIGN KEY ("goalId", "organizationId", "workspaceId") REFERENCES "Goal"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_disposition_scope_fk" FOREIGN KEY ("dispositionId", "organizationId", "workspaceId") REFERENCES "GoalLifecycleDisposition"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_session_scope_fk" FOREIGN KEY ("sessionId", "organizationId", "workspaceId") REFERENCES "ControlSession"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_device_scope_fk" FOREIGN KEY ("deviceId", "organizationId", "workspaceId") REFERENCES "Device"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_membership_scope_fk" FOREIGN KEY ("membershipId", "workspaceId", "closeoutActorUserId") REFERENCES "Membership"("id", "workspaceId", "userId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_repository_scope_fk" FOREIGN KEY ("repositoryId", "organizationId", "workspaceId") REFERENCES "LogicalRepository"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_goal_repo_binding_fk" FOREIGN KEY ("goalRepoBindingId", "organizationId", "workspaceId") REFERENCES "GoalRepoBinding"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_goal_version_scope_fk" FOREIGN KEY ("goalVersionId", "organizationId", "workspaceId", "goalId", "goalVersion", "goalContractDigest") REFERENCES "GoalVersion"("id", "organizationId", "workspaceId", "goalId", "version", "contractDigest") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_device_location_fk" FOREIGN KEY ("deviceRepositoryLocationId", "organizationId", "workspaceId") REFERENCES "DeviceRepositoryLocation"("id", "organizationId", "workspaceId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_provider_attestation_fk" FOREIGN KEY ("providerAttestationId", "organizationId", "workspaceId", "deviceId", "sessionId", "providerEvidenceDigest") REFERENCES "ProviderGoalBindingAttestation"("id", "organizationId", "workspaceId", "deviceId", "sessionId", "providerEvidenceDigest") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "GoalLifecycleCloseout_actor_fk" FOREIGN KEY ("closeoutActorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "GoalLifecycleCloseout_goal_scope_key" ON "GoalLifecycleCloseout"("goalId", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalLifecycleCloseout_id_scope_key" ON "GoalLifecycleCloseout"("id", "organizationId", "workspaceId");
CREATE UNIQUE INDEX "GoalLifecycleCloseout_idempotency_key" ON "GoalLifecycleCloseout"("goalId", "organizationId", "workspaceId", "closeoutIdempotencyKey");
CREATE UNIQUE INDEX "GoalLifecycleCloseout_device_request_key" ON "GoalLifecycleCloseout"("deviceId", "proofRequestId");
CREATE UNIQUE INDEX "GoalLifecycleCloseout_device_nonce_key" ON "GoalLifecycleCloseout"("deviceId", "proofNonce");
CREATE UNIQUE INDEX "GoalLifecycleCloseout_attestation_digest_key" ON "GoalLifecycleCloseout"("closeoutAttestationDigest");
CREATE INDEX "GoalLifecycleCloseout_provider_identity_idx" ON "GoalLifecycleCloseout"("providerGoalId", "providerThreadId");
CREATE INDEX "GoalLifecycleCloseout_binding_revision_idx" ON "GoalLifecycleCloseout"("goalRepoBindingId", "authorityRevision");

CREATE FUNCTION "reject_goal_lifecycle_closeout_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'GoalLifecycleCloseout rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "GoalLifecycleCloseout_immutable_guard"
BEFORE UPDATE OR DELETE ON "GoalLifecycleCloseout"
FOR EACH ROW EXECUTE FUNCTION "reject_goal_lifecycle_closeout_mutation"();
