import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(new URL("../prisma/migrations/0032_external_durable_escrow_admission/migration.sql", import.meta.url), "utf8");
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
const migration031 = readFileSync(new URL("../prisma/migrations/0031_candidate_identity_accepted_escrow_authority/migration.sql", import.meta.url), "utf8");

describe("0032 external durable escrow admission migration", () => {
  it("creates an exact accepted-authority and job/run-bound persistence record", () => {
    expect(migration).toContain('CREATE TABLE "ExternalDurableEscrowAdmission"');
    for (const column of [
      "organizationId", "workspaceId", "goalId", "goalVersionId", "repositoryBindingId", "repositoryId", "deviceId",
      "jobId", "executionRunId", "acceptedCandidateEscrowAuthorityId", "writerLeaseId", "writerEpoch", "writerFencingToken",
      "terminalProofDigest", "candidateContentDigest", "custodyRevision", "baselineCommit", "acceptedEscrowDigest",
      "providerKind", "providerAuthorityDigest", "objectIdentityDigest", "objectVersion", "objectByteLength",
      "objectContentDigest", "writeAcknowledgementDigest", "readbackContentDigest", "independentReadbackDigest",
      "durabilityProvenanceDigest", "retentionPolicyDigest", "requestDigest", "idempotencyKey", "auditEventId",
    ]) expect(migration).toContain(`"${column}"`);

    expect(migration).toContain('"ExternalDurableEscrowAdmission_authority_scope_fk" FOREIGN KEY');
    expect(migration).toContain('"ExternalDurableEscrowAdmission_authority_job_run_fk" FOREIGN KEY');
    expect(migration).toContain('"ExternalDurableEscrowAdmission_job_run_key" UNIQUE');
    expect(migration).toContain('"ExternalDurableEscrowAdmission_idempotency_key" UNIQUE');
    expect(schema).toContain("model ExternalDurableEscrowAdmission {");
    expect(schema).toContain("@@unique([jobId, executionRunId], map: \"ExternalDurableEscrowAdmission_job_run_key\")");
  });

  it("stores only metadata and digest projections, and requires independently verified bytes", () => {
    const model = schema.split("model ExternalDurableEscrowAdmission {")[1]?.split("\n}")[0] ?? "";
    expect(model).not.toMatch(/\b(?:binaryPatch|fileBytes|candidateBytes|credential|secret|accessToken|refreshToken)\b/i);
    expect(migration).toContain('"objectContentDigest" = "readbackContentDigest"');
    expect(migration).toContain('"writeAcknowledgedAt" <= "readbackObservedAt"');
    expect(migration).toContain('"readbackObservedAt" <= "verifiedAt"');
    expect(migration).toContain('"durableEscrowProven" = TRUE');
    expect(migration).toContain('CREATE TRIGGER "ExternalDurableEscrowAdmission_immutable_guard"');
    expect(migration).toContain('BEFORE UPDATE OR DELETE ON "ExternalDurableEscrowAdmission"');
    expect(migration).toContain('CREATE TRIGGER "ExternalDurableEscrowAdmission_no_truncate_guard"');
    expect(migration).toContain('BEFORE TRUNCATE ON "ExternalDurableEscrowAdmission"');
  });

  it("preserves 0031's separate permanent non-durable candidate-authority classification", () => {
    expect(migration031).toContain('"durableEscrowProven" = FALSE');
    expect(schema).toMatch(/model AcceptedCandidateEscrowAuthority \{[\s\S]*?durableEscrowProven\s+Boolean\s+@default\(false\)/);
  });
});
