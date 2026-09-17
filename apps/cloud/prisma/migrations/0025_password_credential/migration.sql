-- PlanLoop-native password factor. This migration is additive and is not
-- applied by this source-closure run; production migration remains gated.
CREATE TABLE "PasswordCredential" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "failedAttempts" INTEGER NOT NULL DEFAULT 0,
  "lockedUntil" TIMESTAMP(3),
  "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "passwordChangedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PasswordCredential_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PasswordCredential_failed_attempts_check" CHECK ("failedAttempts" >= 0),
  CONSTRAINT "PasswordCredential_user_fk" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE UNIQUE INDEX "PasswordCredential_userId_key" ON "PasswordCredential"("userId");
CREATE INDEX "PasswordCredential_active_lockedUntil_idx" ON "PasswordCredential"("active", "lockedUntil");
