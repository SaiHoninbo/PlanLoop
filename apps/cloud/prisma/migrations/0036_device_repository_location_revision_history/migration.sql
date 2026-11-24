BEGIN;

CREATE TABLE "DeviceRepositoryLocationRevision" (
  "id" UUID NOT NULL,
  "deviceRepositoryLocationId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "membershipId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "repositoryId" UUID NOT NULL,
  "canonicalRepoPathHash" TEXT NOT NULL,
  "locationRevision" INTEGER NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeviceRepositoryLocationRevision_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeviceRepositoryLocationRevision_revision_key"
  ON "DeviceRepositoryLocationRevision"("deviceRepositoryLocationId", "locationRevision");
CREATE UNIQUE INDEX "DeviceRepositoryLocationRevision_snapshot_key"
  ON "DeviceRepositoryLocationRevision"("deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "locationRevision", "canonicalRepoPathHash", "observedAt");
CREATE INDEX "DeviceRepositoryLocationRevision_scope_idx"
  ON "DeviceRepositoryLocationRevision"("workspaceId", "membershipId", "deviceId", "repositoryId");

ALTER TABLE "DeviceRepositoryLocationRevision"
  ADD CONSTRAINT "DeviceRepositoryLocationRevision_current_scope_fkey"
  FOREIGN KEY ("deviceRepositoryLocationId", "organizationId", "workspaceId")
  REFERENCES "DeviceRepositoryLocation"("id", "organizationId", "workspaceId")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Preserve the current declaration and every older snapshot still referenced by
-- immutable authority records. The previous FK guaranteed GenesisBootstrap's
-- snapshot was the current row; older attestations/closeouts may predate later
-- location revisions and therefore must be sourced from their own evidence.
INSERT INTO "DeviceRepositoryLocationRevision" (
  "id", "deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId",
  "canonicalRepoPathHash", "locationRevision", "observedAt", "createdAt"
)
SELECT
  gen_random_uuid(), "id", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId",
  "canonicalRepoPathHash", "locationRevision", "observedAt", "updatedAt"
FROM "DeviceRepositoryLocation"
ON CONFLICT ("deviceRepositoryLocationId", "locationRevision") DO NOTHING;

INSERT INTO "DeviceRepositoryLocationRevision" (
  "id", "deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId",
  "canonicalRepoPathHash", "locationRevision", "observedAt", "createdAt"
)
SELECT
  gen_random_uuid(), "deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId",
  "deviceRepositoryPathDigest", "deviceRepositoryLocationRevision", "deviceRepositoryObservedAt", "createdAt"
FROM "ProviderGoalBindingAttestation"
ON CONFLICT ("deviceRepositoryLocationId", "locationRevision") DO NOTHING;

INSERT INTO "DeviceRepositoryLocationRevision" (
  "id", "deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId",
  "canonicalRepoPathHash", "locationRevision", "observedAt", "createdAt"
)
SELECT
  gen_random_uuid(), "deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId",
  "deviceRepositoryPathDigest", "deviceRepositoryLocationRevision", "deviceRepositoryObservedAt", "createdAt"
FROM "GoalLifecycleCloseout"
ON CONFLICT ("deviceRepositoryLocationId", "locationRevision") DO NOTHING;

INSERT INTO "DeviceRepositoryLocationRevision" (
  "id", "deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId",
  "canonicalRepoPathHash", "locationRevision", "observedAt", "createdAt"
)
SELECT
  gen_random_uuid(), "deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId",
  "deviceRepositoryPathDigest", "deviceRepositoryLocationRevision", "deviceRepositoryObservedAt", "createdAt"
FROM "GenesisBootstrap"
ON CONFLICT ("deviceRepositoryLocationId", "locationRevision") DO NOTHING;

-- Move all immutable evidence relationships from the mutable current row to the
-- immutable revision row. Each replacement FK validates the backfill and fails
-- the migration if any historical snapshot cannot be reconstructed exactly.
ALTER TABLE "GenesisBootstrap"
  ADD CONSTRAINT "GenesisBootstrap_location_revision_fkey"
  FOREIGN KEY ("deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "deviceRepositoryLocationRevision", "deviceRepositoryPathDigest", "deviceRepositoryObservedAt")
  REFERENCES "DeviceRepositoryLocationRevision"("deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "locationRevision", "canonicalRepoPathHash", "observedAt")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "ProviderGoalBindingAttestation"
  ADD CONSTRAINT "ProviderGoalBindingAttestation_location_revision_fkey"
  FOREIGN KEY ("deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "deviceRepositoryLocationRevision", "deviceRepositoryPathDigest", "deviceRepositoryObservedAt")
  REFERENCES "DeviceRepositoryLocationRevision"("deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "locationRevision", "canonicalRepoPathHash", "observedAt")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "GoalLifecycleCloseout"
  ADD CONSTRAINT "GoalLifecycleCloseout_device_location_revision_fk"
  FOREIGN KEY ("deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "deviceRepositoryLocationRevision", "deviceRepositoryPathDigest", "deviceRepositoryObservedAt")
  REFERENCES "DeviceRepositoryLocationRevision"("deviceRepositoryLocationId", "organizationId", "workspaceId", "membershipId", "deviceId", "repositoryId", "locationRevision", "canonicalRepoPathHash", "observedAt")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "GenesisBootstrap" DROP CONSTRAINT "GenesisBootstrap_location_fkey";
ALTER TABLE "ProviderGoalBindingAttestation" DROP CONSTRAINT "ProviderGoalBindingAttestation_repository_location_fkey";
ALTER TABLE "GoalLifecycleCloseout" DROP CONSTRAINT "GoalLifecycleCloseout_device_location_fk";
DROP INDEX "DeviceRepositoryLocation_genesis_scope_key";

COMMIT;
