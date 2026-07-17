import { createHmac } from "node:crypto";
import { normalizeIssuer } from "@planloop/shared-contracts";

export function deriveSubjectHash(issuer: string, subject: string, secret: string): string {
  if (!subject) throw new Error("subject is required");
  if (Buffer.byteLength(secret, "utf8") < 32) throw new Error("subject hash secret must contain at least 256 bits");
  const normalizedIssuer = normalizeIssuer(issuer);
  return createHmac("sha256", secret)
    .update(`${normalizedIssuer}\u0000${subject}`, "utf8")
    .digest("base64url");
}
