import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalOrphanDispositionSupervisorBytesV1,
  orphanDispositionSupervisorDigestV1,
  orphanDispositionRepositoryBaselineDigestV1,
  type OrphanDispositionSupervisorObservationV1,
} from "@planloop/shared-contracts";
import { createEd25519OrphanDispositionSupervisorVerifier } from "../src/orphanDispositionSupervisorVerifier.js";

describe("independent orphan disposition Supervisor verifier", () => {
  it("verifies only an exact Ed25519 Supervisor attestation from an injected trust root", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const { privateKey: otherPrivateKey, publicKey: otherPublicKey } = generateKeyPairSync("ed25519");
    const repositoryBaseline = { observedAt: "2026-12-05T02:00:00.000Z", repositoryBindingId: "binding-1", repositoryId: "repo-1",
      canonicalRemoteDigest: "f".repeat(64), branch: "main", head: "c".repeat(40), statusDigest: "a".repeat(64) };
    const observation: OrphanDispositionSupervisorObservationV1 = {
      contractVersion: 1, attestationDigest: "0".repeat(64), attestationKeyId: "test-root-1", attestationSignature: "A".repeat(86),
      observedAt: "2026-12-05T02:00:00.000Z", supervisorId: "supervisor-1", deviceId: "device-1", sessionId: "session-1", hostBootId: "boot-1",
      jobId: "job-1", executionRunId: "run-1", writerLeaseId: "lease-1", repositoryBindingId: "binding-1", processState: "ABSENT",
      repositoryBaselineDigest: orphanDispositionRepositoryBaselineDigestV1(repositoryBaseline),
      pid: 1234, processGroupId: 1234, processGroupIdentityDigest: "a".repeat(64), observedProcessStartIdentityDigest: null,
      processGroupState: "EMPTY", workspace: { pathDigest: "b".repeat(64), device: "100", inode: "200", writeCapability: "REVOKED",
        writeRevocationDigest: "c".repeat(64), enumerationComplete: true, activeWriterProcessCount: 0,
        snapshotDigest: "d".repeat(64), durablePreservationDigest: "d".repeat(64) },
    };
    const digest = orphanDispositionSupervisorDigestV1(observation);
    const unsigned = { ...observation, attestationDigest: digest };
    const signed = { ...unsigned, attestationSignature: sign(null, Buffer.from(canonicalOrphanDispositionSupervisorBytesV1(unsigned)), privateKey).toString("base64url") };
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const verifier = createEd25519OrphanDispositionSupervisorVerifier({ "test-root-1": { supervisorId: "supervisor-1", publicKeyPem } });
    expect(await verifier.verify(signed)).toEqual({ publicKeyFingerprint: createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex") });
    expect(await createEd25519OrphanDispositionSupervisorVerifier({}).verify(signed)).toBeNull();
    expect(await createEd25519OrphanDispositionSupervisorVerifier({ "test-root-1": { supervisorId: "supervisor-1", publicKeyPem: otherPublicKey.export({ type: "spki", format: "pem" }).toString() } }).verify(signed)).toBeNull();
    expect(await createEd25519OrphanDispositionSupervisorVerifier({ "test-root-1": { supervisorId: "other-supervisor", publicKeyPem } }).verify(signed)).toBeNull();
    expect(await createEd25519OrphanDispositionSupervisorVerifier({ "test-root-1": { supervisorId: "supervisor-1", publicKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() } }).verify(signed)).toBeNull();
    expect(await verifier.verify({ ...signed, workspace: { ...signed.workspace, activeWriterProcessCount: 1 } })).toBeNull();
    expect(otherPrivateKey).toBeDefined();
  });
});
