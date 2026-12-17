BEGIN;

-- Persist the capability supply lifecycle as a Cloud-owned catalog. The
-- evidence and audit ledgers are append-only; this migration is source-only
-- until the separately authorized deployment migration gate is run.

CREATE TYPE "PlatformCapabilityLifecycleStatus" AS ENUM (
  'CANDIDATE',
  'INTEGRATION_IN_PROGRESS',
  'PUBLISHED',
  'WITHDRAWN',
  'RETIRED'
);

CREATE TABLE "PlatformCapability" (
  "id" UUID NOT NULL,
  "capabilityId" TEXT NOT NULL,
  "parentCapabilityId" TEXT,
  "categoryId" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "status" "PlatformCapabilityLifecycleStatus" NOT NULL DEFAULT 'CANDIDATE',
  "revision" INTEGER NOT NULL DEFAULT 1,
  "publicationRevision" INTEGER NOT NULL DEFAULT 0,
  "supportedRuntimeIds" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "integrations" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "publication" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlatformCapability_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformCapability_capability_id_key" UNIQUE ("capabilityId"),
  CONSTRAINT "PlatformCapability_shape_check" CHECK (
    "capabilityId" ~ '^[A-Za-z][A-Za-z0-9._:-]{1,127}$'
    AND "categoryId" ~ '^[A-Za-z][A-Za-z0-9._:-]{1,127}$'
    AND length("displayName") BETWEEN 1 AND 256
    AND length("summary") BETWEEN 1 AND 4096
    AND "revision" > 0
    AND "publicationRevision" >= 0
    AND ("parentCapabilityId" IS NULL OR "parentCapabilityId" <> "capabilityId")
    AND jsonb_typeof("supportedRuntimeIds") = 'array'
    AND jsonb_array_length("supportedRuntimeIds") <= 128
    AND jsonb_typeof("integrations") = 'array'
    AND jsonb_array_length("integrations") <= 128
    AND (("status" = 'PUBLISHED') = ("publication" IS NOT NULL))
    AND (
      "publication" IS NULL
      OR COALESCE(
        (
          jsonb_typeof("publication") = 'object'
          AND ("publication"->>'publicationRevision') ~ '^[1-9][0-9]*$'
          AND ("publication"->>'sourceRevision') ~ '^[1-9][0-9]*$'
          AND ("publication"->>'sourceRevision')::integer = "revision" - 1
          AND ("publication"->>'publishedAt') IS NOT NULL
          AND ("publication"->>'publishedByPlatformOwnerId') IS NOT NULL
          AND ("publication"->>'evidenceDigest') ~ '^[a-f0-9]{64}$'
          AND "publicationRevision" = ("publication"->>'publicationRevision')::integer
        ),
        FALSE
      )
    )
  ),
  CONSTRAINT "PlatformCapability_parent_fk"
    FOREIGN KEY ("parentCapabilityId") REFERENCES "PlatformCapability"("capabilityId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "PlatformCapability_catalog_idx"
  ON "PlatformCapability"("status", "categoryId", "displayName");
CREATE INDEX "PlatformCapability_parent_idx"
  ON "PlatformCapability"("parentCapabilityId");

CREATE TABLE "PlatformCapabilityRuntimeEvidence" (
  "id" UUID NOT NULL,
  "capabilityId" TEXT NOT NULL,
  "runtimeId" TEXT NOT NULL,
  "recordDigest" TEXT NOT NULL,
  "readAt" TIMESTAMP(3) NOT NULL,
  "validUntil" TIMESTAMP(3) NOT NULL,
  "readback" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformCapabilityRuntimeEvidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformCapabilityRuntimeEvidence_record_key" UNIQUE ("capabilityId", "runtimeId", "recordDigest"),
  CONSTRAINT "PlatformCapabilityRuntimeEvidence_shape_check" CHECK (
    "runtimeId" ~ '^[A-Za-z][A-Za-z0-9._:-]{1,127}$'
    AND "recordDigest" ~ '^[a-f0-9]{64}$'
    AND "validUntil" > "readAt"
    AND COALESCE(
      jsonb_typeof("readback") = 'object'
      AND "readback"->>'source' = 'CLOUD_AUTHORITATIVE'
      AND "readback"->>'executionAuthority' = 'false'
      AND "readback"->>'capabilityId' = "capabilityId"
      AND "readback"->>'runtimeId' = "runtimeId",
      FALSE
    )
  ),
  CONSTRAINT "PlatformCapabilityRuntimeEvidence_capability_fk"
    FOREIGN KEY ("capabilityId") REFERENCES "PlatformCapability"("capabilityId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "PlatformCapabilityRuntimeEvidence_lookup_idx"
  ON "PlatformCapabilityRuntimeEvidence"("capabilityId", "runtimeId", "validUntil", "readAt");

CREATE TABLE "PlatformCapabilityAuditEvent" (
  "id" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "capabilityId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "eventDigest" TEXT NOT NULL,
  "metadata" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformCapabilityAuditEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlatformCapabilityAuditEvent_digest_key" UNIQUE ("eventDigest"),
  CONSTRAINT "PlatformCapabilityAuditEvent_shape_check" CHECK (
    "action" IN ('CAPABILITY_CANDIDATE_CREATED', 'CAPABILITY_INTEGRATION_UPDATED', 'CAPABILITY_PUBLISHED', 'CAPABILITY_WITHDRAWN', 'CAPABILITY_RETIRED')
    AND "revision" > 0
    AND "eventDigest" ~ '^[a-f0-9]{64}$'
    AND jsonb_typeof("metadata") = 'object'
  ),
  CONSTRAINT "PlatformCapabilityAuditEvent_actor_fk"
    FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "PlatformCapabilityAuditEvent_capability_fk"
    FOREIGN KEY ("capabilityId") REFERENCES "PlatformCapability"("capabilityId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "PlatformCapabilityAuditEvent_capability_time_idx"
  ON "PlatformCapabilityAuditEvent"("capabilityId", "createdAt");
CREATE INDEX "PlatformCapabilityAuditEvent_actor_time_idx"
  ON "PlatformCapabilityAuditEvent"("actorUserId", "createdAt");

CREATE FUNCTION "reject_platform_capability_evidence_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'PlatformCapabilityRuntimeEvidence rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "PlatformCapabilityRuntimeEvidence_immutable_guard"
BEFORE UPDATE OR DELETE ON "PlatformCapabilityRuntimeEvidence"
FOR EACH ROW EXECUTE FUNCTION "reject_platform_capability_evidence_mutation"();
CREATE TRIGGER "PlatformCapabilityRuntimeEvidence_no_truncate_guard"
BEFORE TRUNCATE ON "PlatformCapabilityRuntimeEvidence"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_platform_capability_evidence_mutation"();

CREATE FUNCTION "reject_platform_capability_audit_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'PlatformCapabilityAuditEvent rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "PlatformCapabilityAuditEvent_immutable_guard"
BEFORE UPDATE OR DELETE ON "PlatformCapabilityAuditEvent"
FOR EACH ROW EXECUTE FUNCTION "reject_platform_capability_audit_mutation"();
CREATE TRIGGER "PlatformCapabilityAuditEvent_no_truncate_guard"
BEFORE TRUNCATE ON "PlatformCapabilityAuditEvent"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_platform_capability_audit_mutation"();

COMMIT;
