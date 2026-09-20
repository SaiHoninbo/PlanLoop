import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";

export const GOOGLE_ACCOUNT_BINDING_SCHEMA_VERSION = 1 as const;

export type GoogleAccountAuthorizationStatus = "AUTHORIZED" | "NOT_CONFIGURED" | "NEEDS_REAUTHORIZATION";

export interface GoogleAccountBindingReadback {
  schemaVersion: typeof GOOGLE_ACCOUNT_BINDING_SCHEMA_VERSION;
  provider: "google";
  status: GoogleAccountAuthorizationStatus;
  workspaceId: string;
  planloopAlias: "planloop";
  accountEmail: string;
  accountSubjectHash: string;
  emailVerified: true;
  scopes: string[];
  authorizedAt: string;
  expiresAt: string;
}

export interface GoogleAccountAuthorizationProjection {
  status: GoogleAccountAuthorizationStatus | "UNAVAILABLE";
  capability: "google_account_authorized" | "none";
  workspace_id: string | null;
  planloop_alias: "planloop";
  account_email: string | null;
  email_verified: boolean;
  scopes: string[];
  authorized_at: string | null;
  expires_at: string | null;
  reason?: "binding_missing" | "binding_invalid" | "workspace_mismatch" | "binding_expired";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA256 = /^[a-f0-9]{64}$/iu;
const EMAIL = /^[^@]{1,254}@[A-Za-z0-9._-]{1,254}$/u;
const ISO_DATE = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));

function invalid(): null {
  return null;
}

export function parseGoogleAccountBinding(input: unknown): GoogleAccountBindingReadback | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid();
  const value = input as Record<string, unknown>;
  const allowed = new Set([
    "schemaVersion", "provider", "status", "workspaceId", "planloopAlias", "accountEmail",
    "accountSubjectHash", "emailVerified", "scopes", "authorizedAt", "expiresAt",
  ]);
  if (Object.keys(value).some(key => !allowed.has(key))) return invalid();
  if (
    value.schemaVersion !== GOOGLE_ACCOUNT_BINDING_SCHEMA_VERSION ||
    value.provider !== "google" ||
    (value.status !== "AUTHORIZED" && value.status !== "NOT_CONFIGURED" && value.status !== "NEEDS_REAUTHORIZATION") ||
    typeof value.workspaceId !== "string" || !UUID.test(value.workspaceId) ||
    value.planloopAlias !== "planloop" ||
    typeof value.accountEmail !== "string" || !EMAIL.test(value.accountEmail) ||
    typeof value.accountSubjectHash !== "string" || !SHA256.test(value.accountSubjectHash) ||
    value.emailVerified !== true ||
    !Array.isArray(value.scopes) || value.scopes.length < 1 || value.scopes.length > 16 ||
    value.scopes.some(scope => typeof scope !== "string" || scope.length < 1 || scope.length > 128 || /\s/u.test(scope)) ||
    !ISO_DATE(value.authorizedAt) || !ISO_DATE(value.expiresAt)
  ) return invalid();
  const expiresAt = Date.parse(value.expiresAt as string);
  if (expiresAt <= Date.now()) return {
    schemaVersion: GOOGLE_ACCOUNT_BINDING_SCHEMA_VERSION,
    provider: "google",
    status: "NEEDS_REAUTHORIZATION",
    workspaceId: (value.workspaceId as string).toLowerCase(),
    planloopAlias: "planloop",
    accountEmail: (value.accountEmail as string).toLowerCase(),
    accountSubjectHash: (value.accountSubjectHash as string).toLowerCase(),
    emailVerified: true,
    scopes: [...(value.scopes as string[])],
    authorizedAt: value.authorizedAt as string,
    expiresAt: value.expiresAt as string,
  };
  return {
    schemaVersion: GOOGLE_ACCOUNT_BINDING_SCHEMA_VERSION,
    provider: "google",
    status: value.status as GoogleAccountAuthorizationStatus,
    workspaceId: (value.workspaceId as string).toLowerCase(),
    planloopAlias: "planloop",
    accountEmail: (value.accountEmail as string).toLowerCase(),
    accountSubjectHash: (value.accountSubjectHash as string).toLowerCase(),
    emailVerified: true,
    scopes: [...(value.scopes as string[])],
    authorizedAt: value.authorizedAt as string,
    expiresAt: value.expiresAt as string,
  };
}

export async function readGoogleAccountBinding(filePath: string | undefined, expectedWorkspaceId?: string): Promise<GoogleAccountAuthorizationProjection> {
  const unavailable = (reason: GoogleAccountAuthorizationProjection["reason"]): GoogleAccountAuthorizationProjection => ({
    status: "UNAVAILABLE",
    capability: "none",
    workspace_id: null,
    planloop_alias: "planloop",
    account_email: null,
    email_verified: false,
    scopes: [],
    authorized_at: null,
    expires_at: null,
    reason,
  });
  if (!filePath) return unavailable("binding_missing");
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    if (typeof fsConstants.O_NOFOLLOW !== "number") return unavailable("binding_invalid");
    handle = await fs.open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 64 * 1024) return unavailable("binding_invalid");
    const data = await handle.readFile();
    const parsed = parseGoogleAccountBinding(JSON.parse(data.toString("utf8")));
    if (!parsed) return unavailable("binding_invalid");
    if (expectedWorkspaceId && parsed.workspaceId !== expectedWorkspaceId.trim().toLowerCase()) return unavailable("workspace_mismatch");
    if (parsed.status === "NEEDS_REAUTHORIZATION") return {
      status: parsed.status,
      capability: "none",
      workspace_id: parsed.workspaceId,
      planloop_alias: "planloop",
      account_email: null,
      email_verified: false,
      scopes: [],
      authorized_at: null,
      expires_at: parsed.expiresAt,
      reason: "binding_expired",
    };
    if (parsed.status !== "AUTHORIZED") return unavailable("binding_missing");
    return {
      status: "AUTHORIZED",
      capability: "google_account_authorized",
      workspace_id: parsed.workspaceId,
      planloop_alias: "planloop",
      account_email: parsed.accountEmail,
      email_verified: parsed.emailVerified,
      scopes: parsed.scopes,
      authorized_at: parsed.authorizedAt,
      expires_at: parsed.expiresAt,
    };
  } catch {
    return unavailable("binding_invalid");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
