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

export type SubjectHashMatchStatus = "NONE" | "NEW_ONLY" | "OLD_ONLY" | "SAME_USER_DUAL_MATCH" | "AMBIGUOUS";
export interface SubjectHashMatch { id: string; subjectHash: string; }
export interface SubjectHashMatchResult { status: SubjectHashMatchStatus; userId?: string; }
export interface SubjectHashRehashPlan { status: "NO_REHASH" | "OLD_ONLY_PENDING" | "AMBIGUOUS"; userId?: string; expectedOldHash?: string; nextHash?: string; }

export function classifySubjectHashMatches(input: { currentHash: string; previousHash?: string; matches: SubjectHashMatch[] }): SubjectHashMatchResult {
  const current = input.matches.filter((m) => m.subjectHash === input.currentHash);
  const previous = input.previousHash && input.previousHash !== input.currentHash
    ? input.matches.filter((m) => m.subjectHash === input.previousHash) : [];
  const ids = new Set([...current, ...previous].map((m) => m.id));
  if (ids.size === 0) return { status: "NONE" };
  if (ids.size > 1) return { status: "AMBIGUOUS" };
  const userId = [...ids][0];
  if (!userId) return { status: "AMBIGUOUS" };
  if (current.length && previous.length) return { status: "SAME_USER_DUAL_MATCH", userId };
  if (current.length) return { status: "NEW_ONLY", userId };
  if (previous.length) return { status: "OLD_ONLY", userId };
  return { status: "NONE" };
}

export function planSubjectHashRehash(input: { currentHash: string; previousHash?: string; matches: SubjectHashMatch[] }): SubjectHashRehashPlan {
  const result = classifySubjectHashMatches(input);
  if (result.status === "OLD_ONLY" && result.userId && input.previousHash) {
    return { status: "OLD_ONLY_PENDING", userId: result.userId, expectedOldHash: input.previousHash, nextHash: input.currentHash };
  }
  if (result.status === "AMBIGUOUS" || result.status === "SAME_USER_DUAL_MATCH") return { status: "AMBIGUOUS" };
  return { status: "NO_REHASH", ...(result.userId ? { userId: result.userId } : {}) };
}
