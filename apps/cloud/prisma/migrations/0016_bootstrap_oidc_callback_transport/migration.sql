-- Durable, pre-platform OAuth authorization attempt ledger for bootstrap.
-- No foreign keys are used because the callback can precede Organization and
-- Workspace creation during the zero-to-one authority bootstrap.

CREATE TABLE "BootstrapOidcTransaction" (
  "id" UUID NOT NULL,
  "attemptId" UUID NOT NULL,
  "operationId" UUID NOT NULL,
  "stateHash" TEXT NOT NULL,
  "nonceHash" TEXT NOT NULL,
  "issuer" TEXT NOT NULL,
  "audience" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "codeChallenge" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "consumedAt" TIMESTAMP(3),
  "consumedBy" TEXT,
  CONSTRAINT "BootstrapOidcTransaction_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BootstrapOidcTransaction_state_hash_check" CHECK ("stateHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "BootstrapOidcTransaction_nonce_hash_check" CHECK ("nonceHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "BootstrapOidcTransaction_code_challenge_check" CHECK ("codeChallenge" ~ '^[A-Za-z0-9_-]{43}$'),
  CONSTRAINT "BootstrapOidcTransaction_status_check" CHECK (
    ("status" = 'PENDING' AND "consumedAt" IS NULL AND "consumedBy" IS NULL)
    OR ("status" = 'CONSUMED' AND "consumedAt" IS NOT NULL AND "consumedBy" = 'oauth-callback')
    OR ("status" = 'EXPIRED' AND "consumedAt" IS NOT NULL AND "consumedBy" = 'oauth-callback-expired')
    OR ("status" = 'REVOKED' AND "consumedAt" IS NOT NULL AND "consumedBy" = 'oauth-callback-denied')
  ),
  CONSTRAINT "BootstrapOidcTransaction_expiry_check" CHECK ("expiresAt" > "createdAt")
);

CREATE UNIQUE INDEX "BootstrapOidcTransaction_attemptId_key" ON "BootstrapOidcTransaction"("attemptId");
CREATE UNIQUE INDEX "BootstrapOidcTransaction_operationId_key" ON "BootstrapOidcTransaction"("operationId");
CREATE UNIQUE INDEX "BootstrapOidcTransaction_stateHash_key" ON "BootstrapOidcTransaction"("stateHash");
CREATE UNIQUE INDEX "BootstrapOidcTransaction_nonceHash_key" ON "BootstrapOidcTransaction"("nonceHash");
CREATE INDEX "BootstrapOidcTransaction_status_expires_idx" ON "BootstrapOidcTransaction"("status", "expiresAt");
CREATE INDEX "BootstrapOidcTransaction_attempt_status_idx" ON "BootstrapOidcTransaction"("attemptId", "status");
CREATE INDEX "BootstrapOidcTransaction_operation_status_idx" ON "BootstrapOidcTransaction"("operationId", "status");

CREATE FUNCTION "reject_bootstrap_oidc_transaction_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'BootstrapOidcTransaction rows are immutable except for status consumption' USING ERRCODE = '55000';
  END IF;
  IF OLD."status" <> 'PENDING'
    OR NEW."id" <> OLD."id"
    OR NEW."attemptId" <> OLD."attemptId"
    OR NEW."operationId" <> OLD."operationId"
    OR NEW."stateHash" <> OLD."stateHash"
    OR NEW."nonceHash" <> OLD."nonceHash"
    OR NEW."issuer" <> OLD."issuer"
    OR NEW."audience" <> OLD."audience"
    OR NEW."clientId" <> OLD."clientId"
    OR NEW."redirectUri" <> OLD."redirectUri"
    OR NEW."codeChallenge" <> OLD."codeChallenge"
    OR NEW."createdAt" <> OLD."createdAt"
    OR NEW."expiresAt" <> OLD."expiresAt"
    OR NEW."status" NOT IN ('CONSUMED', 'EXPIRED', 'REVOKED')
    OR NEW."consumedAt" IS NULL
    OR NEW."consumedBy" IS NULL
    OR NEW."consumedAt" < OLD."createdAt"
  THEN
    RAISE EXCEPTION 'BootstrapOidcTransaction transition is invalid' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "BootstrapOidcTransaction_transition_guard"
BEFORE UPDATE OR DELETE ON "BootstrapOidcTransaction"
FOR EACH ROW EXECUTE FUNCTION "reject_bootstrap_oidc_transaction_mutation"();
