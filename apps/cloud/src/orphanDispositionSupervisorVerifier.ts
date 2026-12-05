import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import {
  canonicalOrphanDispositionSupervisorBytesV1,
  orphanDispositionSupervisorDigestV1,
  parseOrphanDispositionSupervisorObservationV1,
  type OrphanDispositionSupervisorObservationV1,
} from "@planloop/shared-contracts";

export interface OrphanDispositionSupervisorVerifier {
  verify(observation: OrphanDispositionSupervisorObservationV1): Promise<{ publicKeyFingerprint: string } | null>;
}

export interface OrphanDispositionSupervisorTrustedKey {
  supervisorId: string;
  publicKeyPem: string;
}

/**
 * Runtime seam for an independently provisioned Supervisor trust root.
 * No keys are compiled into Cloud and an empty configuration verifies nothing.
 */
export function createEd25519OrphanDispositionSupervisorVerifier(
  trustedKeys: Readonly<Record<string, OrphanDispositionSupervisorTrustedKey>>,
): OrphanDispositionSupervisorVerifier {
  const keys = new Map<string, { publicKey: ReturnType<typeof createPublicKey>; supervisorId: string }>();
  for (const [keyId, trusted] of Object.entries(trustedKeys)) {
    const pem = trusted?.publicKeyPem;
    if (!keyId || !pem || !trusted.supervisorId || !pem.includes("-----BEGIN PUBLIC KEY-----") || /PRIVATE KEY/u.test(pem)) continue;
    try {
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType === "ed25519" && key.type === "public") keys.set(keyId, { publicKey: key, supervisorId: trusted.supervisorId });
    } catch {
      // Invalid trust-root entries are unavailable; they are never silently accepted.
    }
  }
  return Object.freeze({
    async verify(input: OrphanDispositionSupervisorObservationV1) {
      let observation: OrphanDispositionSupervisorObservationV1;
      try { observation = parseOrphanDispositionSupervisorObservationV1(input); }
      catch { return null; }
      const trusted = keys.get(observation.attestationKeyId);
      if (!trusted || trusted.supervisorId !== observation.supervisorId
        || orphanDispositionSupervisorDigestV1(observation) !== observation.attestationDigest) return null;
      const signature = Buffer.from(observation.attestationSignature, "base64url");
      if (signature.length !== 64 || signature.toString("base64url") !== observation.attestationSignature) return null;
      try {
        if (!verifySignature(null, Buffer.from(canonicalOrphanDispositionSupervisorBytesV1(observation)), trusted.publicKey, signature)) return null;
      } catch {
        return null;
      }
      const publicKeyFingerprint = createHash("sha256").update(trusted.publicKey.export({ type: "spki", format: "der" })).digest("hex");
      return { publicKeyFingerprint };
    },
  });
}
