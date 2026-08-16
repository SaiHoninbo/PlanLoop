import { createHash } from "node:crypto";
import type { VideoAuthoritySnapshot } from "@planloop/shared-contracts";
import { CloudDomainError } from "../errors.js";
import { VideoCapabilityService } from "./videoCapabilityService.js";
import { assertSafeDouyinUrl } from "./urlSafety.js";

export const VIDEO_ACCESS_POLICY_BRAND: unique symbol = Symbol("planloop.video-capability-policy");

export interface VideoAccessRequest {
  url: string;
  headers: Record<string, unknown>;
}

export interface VideoAccessPolicy {
  readonly mode: "video_capability";
  readonly [VIDEO_ACCESS_POLICY_BRAND]: true;
  authorize(request: VideoAccessRequest): Promise<VideoAuthoritySnapshot>;
}

export interface VideoRequestLedger {
  reserve(snapshot: VideoAuthoritySnapshot, requestDigest: string, now?: number): Promise<void>;
}

/** Source/test-only bounded ledger. Production must provide a durable,
 * authority-scoped implementation before a provider-capable route is wired. */
export class InMemoryVideoRequestLedger implements VideoRequestLedger {
  private readonly reservations = new Map<string, { digest: string; expiresAt: number }>();

  constructor(private readonly maxEntries = 256, private readonly ttlMs = 5 * 60_000) {}

  async reserve(snapshot: VideoAuthoritySnapshot, requestDigest: string, now = Date.now()): Promise<void> {
    for (const [key, value] of this.reservations) if (value.expiresAt <= now) this.reservations.delete(key);
    const key = snapshot.authorityId;
    const existing = this.reservations.get(key);
    if (existing) {
      if (existing.digest === requestDigest) throw new CloudDomainError("VIDEO_CAPABILITY_REPLAY", "video capability replay is not permitted", 409);
      throw new CloudDomainError("VIDEO_REQUEST_CONFLICT", "video capability is bound to a different request", 409);
    }
    if (this.reservations.size >= this.maxEntries) throw new CloudDomainError("VIDEO_QUOTA_EXCEEDED", "video request capacity is exhausted", 429);
    this.reservations.set(key, { digest: requestDigest, expiresAt: now + this.ttlMs });
  }
}

function headerValues(headers: Record<string, unknown>, name: string): Array<string | string[]> {
  return Object.entries(headers).filter(([key]) => key.toLowerCase() === name).map(([, value]) => value).filter((value): value is string | string[] => value !== undefined);
}

function extractCapability(headers: Record<string, unknown>): string {
  const values = headerValues(headers, "authorization");
  if (values.length !== 1 || Array.isArray(values[0])) throw new CloudDomainError("VIDEO_AUTH_REQUIRED", "video capability authorization is required", 401);
  const value = values[0];
  if (typeof value !== "string" || !/^Bearer [A-Za-z0-9_-]{20,512}$/.test(value)) throw new CloudDomainError("VIDEO_AUTH_INVALID", "video capability authorization is invalid", 401);
  if (Object.keys(headers).some((key) => key.toLowerCase() === "cf-access-jwt-assertion" || key.toLowerCase().startsWith("x-forwarded-") || key.toLowerCase().startsWith("x-planloop-"))) {
    throw new CloudDomainError("VIDEO_AUTH_AMBIGUOUS", "video capability authorization is ambiguous", 401);
  }
  return value.slice("Bearer ".length);
}

function requestDigest(url: string): string {
  try {
    // Bind the capability to the exact supported source, before introspection
    // or ledger reservation.  A capability must never be consumed for an
    // arbitrary URL (including private/local targets or unsupported schemes).
    const parsed = assertSafeDouyinUrl(url);
    return createHash("sha256").update(parsed.toString(), "utf8").digest("base64url");
  } catch {
    throw new CloudDomainError("VIDEO_REQUEST_INVALID", "video request is invalid", 400);
  }
}

export function createVideoAccessPolicy(input: {
  capabilities: VideoCapabilityService;
  ledger: VideoRequestLedger;
}): VideoAccessPolicy {
  return {
    mode: "video_capability",
    [VIDEO_ACCESS_POLICY_BRAND]: true,
    authorize: async (request) => {
      if (!request || typeof request.url !== "string") throw new CloudDomainError("VIDEO_REQUEST_INVALID", "video request is invalid", 400);
      // Validate and canonicalize the URL first.  This ordering prevents an
      // invalid request from introspecting or reserving a valid capability.
      const digest = requestDigest(request.url);
      const token = extractCapability(request.headers ?? {});
      const snapshot = await input.capabilities.introspect(token);
      await input.ledger.reserve(snapshot, digest);
      return snapshot;
    },
  };
}
