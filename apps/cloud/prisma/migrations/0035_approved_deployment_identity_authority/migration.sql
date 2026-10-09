-- Separate independent deployment approval from both runtime self-report and
-- Deployment Custody provenance. This migration is source-only until applied
-- through the staging migration material gate.

CREATE TABLE "ApprovedDeploymentIdentity" (
  "id" UUID NOT NULL,
  "schemaVersion" INTEGER NOT NULL DEFAULT 1,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "approvedByUserId" UUID NOT NULL,
  "providerId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "projectName" TEXT NOT NULL,
  "environmentId" TEXT NOT NULL,
  "environmentName" TEXT NOT NULL,
  "serviceId" TEXT NOT NULL,
  "serviceName" TEXT NOT NULL,
  "deploymentId" TEXT NOT NULL,
  "commitSha" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "identityDigest" TEXT NOT NULL,
  "sourceCustodyRecordDigest" TEXT NOT NULL,
  "recordDigest" TEXT NOT NULL,
  "auditEventId" UUID NOT NULL,
  "approvedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApprovedDeploymentIdentity_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApprovedDeploymentIdentity_identity_check" CHECK (
    "schemaVersion" = 1
    AND "providerId" = 'RAILWAY'
    AND "projectName" = 'PlanLoop-Cloud'
    AND "environmentName" = 'production'
    AND "serviceName" = 'planloop-cloud'
    AND "branch" = 'main'
    AND "commitSha" ~ '^[0-9a-f]{40}$'
    AND "identityDigest" ~ '^[0-9a-f]{64}$'
    AND "sourceCustodyRecordDigest" ~ '^[0-9a-f]{64}$'
    AND "recordDigest" ~ '^[0-9a-f]{64}$'
    AND length("providerId") BETWEEN 1 AND 64
    AND length("projectId") BETWEEN 1 AND 256
    AND length("environmentId") BETWEEN 1 AND 256
    AND length("serviceId") BETWEEN 1 AND 256
    AND length("deploymentId") BETWEEN 1 AND 256
    AND length("branch") BETWEEN 1 AND 255
  ),
  CONSTRAINT "ApprovedDeploymentIdentity_audit_event_key" UNIQUE ("auditEventId"),
  CONSTRAINT "ApprovedDeploymentIdentity_idempotency_key" UNIQUE ("organizationId", "workspaceId", "identityDigest", "sourceCustodyRecordDigest"),
  CONSTRAINT "ApprovedDeploymentIdentity_organization_fk"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ApprovedDeploymentIdentity_workspace_fk"
    FOREIGN KEY ("workspaceId", "organizationId") REFERENCES "Workspace"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ApprovedDeploymentIdentity_approver_fk"
    FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ApprovedDeploymentIdentity_audit_event_fk"
    FOREIGN KEY ("auditEventId") REFERENCES "AuditEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE INDEX "ApprovedDeploymentIdentity_scope_time_idx"
  ON "ApprovedDeploymentIdentity"("organizationId", "workspaceId", "providerId", "environmentName", "serviceName", "createdAt");

CREATE FUNCTION "reject_approved_deployment_identity_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ApprovedDeploymentIdentity rows are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "ApprovedDeploymentIdentity_immutable_guard"
BEFORE UPDATE OR DELETE ON "ApprovedDeploymentIdentity"
FOR EACH ROW EXECUTE FUNCTION "reject_approved_deployment_identity_mutation"();

CREATE TRIGGER "ApprovedDeploymentIdentity_no_truncate_guard"
BEFORE TRUNCATE ON "ApprovedDeploymentIdentity"
FOR EACH STATEMENT EXECUTE FUNCTION "reject_approved_deployment_identity_mutation"();
