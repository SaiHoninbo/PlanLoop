import { timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

/**
 * Local mcp-local authentication is deliberately a separate lane from the
 * managed 8888 authority exchange.  It is a shared secret for the temporary
 * loopback runtime only; it is never a Cloud credential and must not be
 * included in status payloads or logs.
 */
export const LOCAL_AUTH_TOKEN_ENV = "MCP_LOCAL_AUTH_TOKEN";
export const LOCAL_AUTH_TOKEN_FILE_ENV = "MCP_LOCAL_AUTH_TOKEN_FILE";
const MIN_LOCAL_AUTH_TOKEN_LENGTH = 32;
const MAX_LOCAL_AUTH_TOKEN_LENGTH = 256;

export function validateLocalAuthToken(raw: string, source = LOCAL_AUTH_TOKEN_ENV): string {
  const token = raw.trim();
  if (
    token.length < MIN_LOCAL_AUTH_TOKEN_LENGTH ||
    token.length > MAX_LOCAL_AUTH_TOKEN_LENGTH ||
    !/^[A-Za-z0-9_-]+$/u.test(token)
  ) {
    throw new Error(
      `${source} must be a 32-256 character base64url token (letters, numbers, "_" or "-").`,
    );
  }
  return token;
}

function getBearerToken(headers: IncomingHttpHeaders): string | undefined {
  const raw = headers.authorization;
  if (typeof raw !== "string") return undefined;
  const match = /^Bearer ([A-Za-z0-9_-]+)$/u.exec(raw);
  return match?.[1];
}

export function localAuthTokenMatches(headers: IncomingHttpHeaders, expectedToken: string): boolean {
  const suppliedToken = getBearerToken(headers);
  if (!suppliedToken) return false;

  const expected = Buffer.from(expectedToken, "utf8");
  const supplied = Buffer.from(suppliedToken, "utf8");
  if (expected.length !== supplied.length) return false;
  return timingSafeEqual(expected, supplied);
}
