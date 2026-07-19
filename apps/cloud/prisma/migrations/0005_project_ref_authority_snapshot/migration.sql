ALTER TABLE "ControlSession"
  ADD COLUMN "projectRef" TEXT;

CREATE TABLE "AuthoritySnapshotNonce" (
  "id" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "sessionId" TEXT NOT NULL,
  "nonce" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "expectedAuthorityRevision" INTEGER,
  "issuedAt" TIMESTAMP(3) NOT NULL,
  "retentionExpiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuthoritySnapshotNonce_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AuthoritySnapshotNonce_deviceId_nonce_key"
  ON "AuthoritySnapshotNonce"("deviceId", "nonce");
CREATE INDEX "AuthoritySnapshotNonce_retentionExpiresAt_idx"
  ON "AuthoritySnapshotNonce"("retentionExpiresAt");
CREATE INDEX "AuthoritySnapshotNonce_sessionId_createdAt_idx"
  ON "AuthoritySnapshotNonce"("sessionId", "createdAt");

ALTER TABLE "AuthoritySnapshotNonce"
  ADD CONSTRAINT "AuthoritySnapshotNonce_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
