BEGIN;

CREATE TABLE "ApprovedDeploymentIdentity" (
  "id" UUID NOT NULL,
  "schemaVersion" INTEGER NOT NULL DEFAULT 1,
  "organizationId" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "approvedByUserId" UUID NOT NULL,
  "target" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "projectId" UUID NOT NULL,
  "projectName" TEXT NOT NULL,
  "environmentId" UUID NOT NULL,
  "environmentName" TEXT NOT NULL,
  "serviceId" UUID NOT NULL,
  "serviceName" TEXT NOT NULL,
  "repository" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "deploymentId" UUID NOT NULL,
  "commitSha" TEXT NOT NULL,
  "sourceTree" TEXT NOT NULL,
  "identityDigest" TEXT NOT NULL,
  "sourceCustodyRecordDigest" TEXT NOT NULL,
  "recordDigest" TEXT NOT NULL,
  "auditEventId" UUID NOT NULL,
  "approvedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApprovedDeploymentIdentity_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApprovedDeploymentIdentity_target_check" CHECK ("target" IN ('CLOUD', 'NATIVE_MCP')),
  CONSTRAINT "ApprovedDeploymentIdentity_shape_check" CHECK (
    "schemaVersion" = 1
    AND "providerId" = 'RAILWAY'
    AND "environmentName" = 'production'
    AND "branch" = 'main'
    AND "repository" = 'saihoninbo/planloop'
    AND "commitSha" ~ '^(?:[a-f0-9]{40}|[a-f0-9]{64})$'
    AND "sourceTree" ~ '^(?:[a-f0-9]{40}|[a-f0-9]{64})$'
    AND "identityDigest" ~ '^[a-f0-9]{64}$'
    AND "sourceCustodyRecordDigest" ~ '^[a-f0-9]{64}$'
    AND "recordDigest" ~ '^[a-f0-9]{64}$'
    AND length("projectName") BETWEEN 1 AND 256
    AND length("environmentName") BETWEEN 1 AND 256
    AND length("serviceName") BETWEEN 1 AND 256
  ),
  CONSTRAINT "ApprovedDeploymentIdentity_audit_event_key" UNIQUE ("auditEventId"),
  CONSTRAINT "ApprovedDeploymentIdentity_idempotency_key" UNIQUE ("organizationId", "workspaceId", "target", "identityDigest", "sourceCustodyRecordDigest"),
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
  ON "ApprovedDeploymentIdentity"("organizationId", "workspaceId", "target", "approvedAt");
CREATE INDEX "ApprovedDeploymentIdentity_service_time_idx"
  ON "ApprovedDeploymentIdentity"("target", "projectId", "environmentId", "serviceId", "approvedAt");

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

COMMIT;
