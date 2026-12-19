import { afterEach, describe, expect, it } from "vitest";
import { ENGINEERING_EVIDENCE_DEPENDENCY_ATTESTATION_V1_KEY as KEY } from "@planloop/shared-contracts";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { createNativeApiTestRuntime, issueNativeApiTestBearer } from "./helpers/nativeApiAuthFixture.js";
import { evidenceIds as ids, evidenceTestTime, makeEvidenceAttestationPrisma } from "./helpers/evidenceDependencyAttestationFixture.js";

const apps: ReturnType<typeof buildCloudApp>[] = [];
function app(options: { membershipId?: string; membershipActive?: boolean } = {}) {
  const db = makeEvidenceAttestationPrisma();
  const server = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]), deviceStore: new InMemoryDeviceStore(), goalBindingPrisma: db,
    nativeHumanAuth: createNativeApiTestRuntime(ids.organizationId, { userId: ids.actorUserId, membershipId: ids.membershipId }),
    resolveMembership: async () => ({ membershipActive: options.membershipActive ?? true, role: "workspace_admin", userId: ids.actorUserId, membershipId: options.membershipId ?? ids.membershipId }),
  });
  apps.push(server); return { server, db };
}
const scanUrl = `/v1/goals/${ids.goalId}/contradiction-searches/scan`;
const readUrl = `/v1/goals/${ids.goalId}/claim-graph?workspaceId=${ids.workspaceId}&sessionId=${ids.sessionId}`;
const headers = async () => ({ authorization: `Bearer ${await issueNativeApiTestBearer(ids.organizationId, ids.actorUserId, { membershipId: ids.membershipId })}` });
afterEach(async () => { await Promise.all(apps.splice(0).map(server => server.close())); });

describe("authenticated product route for typed evidence dependencies", () => {
  it("executes scanner and exact authenticated GET with real route composition", async () => {
    const { server, db } = app();
    const response = await server.inject({ method: "POST", url: scanUrl, headers: await headers(), payload: { workspaceId: ids.workspaceId, sessionId: ids.sessionId } });
    expect(response.statusCode).toBe(200);
    expect(response.json().evidenceDependencyApplicability[0]).toMatchObject({ applicability: "REUSABLE", attestation: { dependencies: { goalVersionId: ids.goalVersionId, repositoryBindingId: ids.bindingId } } });
    expect(response.json().claimEvidenceApplicability[0]).toMatchObject({ claimId: ids.claimId, obligationIds: ["obligation-1"], applicability: "NOT_PROVEN" });
    const read = await server.inject({ method: "GET", url: readUrl, headers: await headers() });
    expect(read.statusCode).toBe(200);
    expect(read.json().evidenceDependencyApplicability).toEqual(response.json().evidenceDependencyApplicability);
    expect(db.state.evidence).toHaveLength(1);
  });

  it("denies missing bearer and another actor's session before writing", async () => {
    const missing = app();
    expect((await missing.server.inject({ method: "POST", url: scanUrl, payload: { workspaceId: ids.workspaceId, sessionId: ids.sessionId } })).statusCode).toBe(401);
    const wrong = app({ membershipId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" });
    const result = await wrong.server.inject({ method: "POST", url: scanUrl, headers: await headers(), payload: { workspaceId: ids.workspaceId, sessionId: ids.sessionId } });
    expect(result.statusCode).toBe(403); expect(result.json().error).toBe("EVIDENCE_DEPENDENCY_SESSION_MISMATCH");
    expect(wrong.db.state.evidence).toHaveLength(0);
    expect((await wrong.server.inject({ method: "GET", url: readUrl, headers: await headers() })).statusCode).toBe(403);
  });

  it.each(["goalVersionId", "repositoryBindingId", "authorityRevision", "sourcePaths", "actorMembershipId"])("rejects caller-supplied %s instead of promoting it", async key => {
    const { server, db } = app();
    const response = await server.inject({ method: "POST", url: scanUrl, headers: await headers(), payload: { workspaceId: ids.workspaceId, sessionId: ids.sessionId, [key]: key === "sourcePaths" ? ["src/fake.ts"] : "caller-value" } });
    expect(response.statusCode).toBe(400); expect(db.state.evidence).toHaveLength(0);
    expect((await server.inject({ method: "GET", url: `${readUrl}&${key}=caller-value`, headers: await headers() })).statusCode).toBe(400);
  });

  it("blocks reserved metadata on generic evidence POST while preserving ordinary untyped evidence", async () => {
    const { server, db } = app();
    const payload = { workspaceId: ids.workspaceId, evidenceClass: "NOTE", payloadDigest: "a".repeat(64), observedAt: "2026-10-04T00:00:00.000Z", freshnessExpiresAt: null, provenance: { [KEY]: { contractVersion: 1 } }, scope: {}, sourceRef: null, artifactRefs: [] };
    const response = await server.inject({ method: "POST", url: `/v1/goals/${ids.goalId}/evidence`, headers: await headers(), payload });
    expect(response.statusCode).toBe(409); expect(response.json().error).toBe("EVIDENCE_DEPENDENCY_ATTESTATION_CLOUD_OWNED");
    expect(db.state.evidence).toHaveLength(0);
    const ordinary = await server.inject({ method: "POST", url: `/v1/goals/${ids.goalId}/evidence`, headers: await headers(), payload: { ...payload, provenance: { source: "human-note" } } });
    expect(ordinary.statusCode).toBe(201);
    expect((await server.inject({ method: "GET", url: readUrl, headers: await headers() })).json().evidenceDependencyApplicability[0].applicability).toBe("NOT_PROVEN");
  });

  it("rejects a caller-supplied independent verification assertion at the generic HTTP boundary", async () => {
    const { server, db } = app();
    const payload = { workspaceId: ids.workspaceId, independent: true, verifierId: "caller-asserted", verifierVersion: "1" };
    const missingBearer = await server.inject({ method: "POST", url: `/v1/goals/${ids.goalId}/verifications`, payload });
    expect(missingBearer.statusCode).toBe(401);
    const response = await server.inject({
      method: "POST",
      url: `/v1/goals/${ids.goalId}/verifications`,
      headers: await headers(),
      payload,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe("VERIFICATION_INDEPENDENCE_NOT_ATTESTED");
    expect(db.state.verifications).toHaveLength(0);

    const observation = await server.inject({
      method: "POST",
      url: `/v1/goals/${ids.goalId}/verifications`,
      headers: await headers(),
      payload: {
        workspaceId: ids.workspaceId,
        claimId: ids.claimId,
        epistemicState: "UNVERIFIED",
        classificationReason: "NONE",
        sourceV1State: null,
        evidenceItemIds: [],
        evaluatedAt: evidenceTestTime,
        verifierId: "caller-observation",
        verifierVersion: "1",
        independent: false,
        complete: false,
        fresh: true,
        obligationIds: [],
      },
    });
    expect(observation.statusCode).toBe(201);
    expect(db.state.verifications).toMatchObject([{ independent: false, epistemicState: "UNVERIFIED" }]);
  });

  it("preserves the old unscoped scan without inventing a repository binding", async () => {
    const { server, db } = app();
    const response = await server.inject({ method: "POST", url: scanUrl, headers: await headers(), payload: { workspaceId: ids.workspaceId } });
    expect(response.statusCode).toBe(200); expect(response.json().evidenceDependencyApplicability[0].applicability).toBe("NOT_PROVEN");
    expect(db.state.evidence[0].provenance).not.toHaveProperty(KEY);
  });
});
