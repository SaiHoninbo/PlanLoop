-- Keep deployment approvals bound to the canonical Cloud service while
-- allowing isolated Staging Cloud to persist its own runtime identity.
ALTER TABLE "ApprovedDeploymentIdentity"
  DROP CONSTRAINT "ApprovedDeploymentIdentity_identity_check";

ALTER TABLE "ApprovedDeploymentIdentity"
  ADD CONSTRAINT "ApprovedDeploymentIdentity_identity_check" CHECK (
    "schemaVersion" = 1
    AND "providerId" = 'RAILWAY'
    AND "projectName" = 'PlanLoop-Cloud'
    AND (
      ("environmentName" = 'production' AND "serviceName" = 'planloop-cloud' AND "branch" = 'main')
      OR
      ("environmentName" = 'staging' AND "serviceName" = 'PlanLoop' AND "branch" = 'codex/planloop-capability-staging-20261022')
    )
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
  );
