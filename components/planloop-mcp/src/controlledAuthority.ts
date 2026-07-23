import { parseControlAuthoritySnapshot, type ControlAuthoritySnapshot } from "@planloop/shared-contracts";

export class ControlledAuthorityError extends Error {
  constructor(readonly code: string, message: string, readonly httpStatus = 401) {
    super(message);
    this.name = "ControlledAuthorityError";
  }
}

export function parseCapabilityBearer(headers: { authorization?: unknown }): string {
  const raw = headers.authorization;
  if (typeof raw !== "string") {
    throw new ControlledAuthorityError("CAPABILITY_REQUIRED", "Readonly capability is required.");
  }
  const match = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(raw);
  if (!match) {
    throw new ControlledAuthorityError("INVALID_CAPABILITY_HEADER", "Readonly capability header is invalid.");
  }
  return match[1];
}

export function parseAuthorityResponse(input: unknown): ControlAuthoritySnapshot {
  try {
    return parseControlAuthoritySnapshot(input);
  } catch {
    throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Control authority response is invalid.", 503);
  }
}
