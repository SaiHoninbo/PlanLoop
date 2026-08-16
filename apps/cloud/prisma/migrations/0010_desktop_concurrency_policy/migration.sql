-- V2 desktop concurrency policy. Forward-only, local/non-production execution.
ALTER TABLE "Membership"
  ADD COLUMN "desktopConcurrentLimit" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "Device"
  ADD COLUMN "desktopLeaseExpiresAt" TIMESTAMP(3);

CREATE INDEX "Device_membershipId_status_desktopLeaseExpiresAt_idx"
  ON "Device"("membershipId", "status", "desktopLeaseExpiresAt");

ALTER TABLE "Membership"
  ADD CONSTRAINT "Membership_desktopConcurrentLimit_range"
  CHECK ("desktopConcurrentLimit" BETWEEN 1 AND 32);
