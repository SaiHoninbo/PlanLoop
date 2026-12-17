import { CloudDomainError } from "./errors.js";
import type { NativeHumanAuthVerificationDelivery } from "./nativeHumanAuthService.js";

const DEFAULT_API_BASE = "https://api.cloudflare.com/client/v4";
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;

export interface CloudflareEmailVerificationDeliveryConfig {
  accountId: string;
  fromAddress: string;
  /** Deployment-owned secret. It must never be serialized or logged. */
  apiToken: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface CloudflareEmailVerificationDeliveryOptions extends CloudflareEmailVerificationDeliveryConfig {
  fetchImpl?: typeof fetch;
}

function assertSafeHttpsUrl(value: string, label: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${label} must be a safe HTTPS URL`); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label} must be a safe HTTPS URL`);
  }
  return url.toString().replace(/\/$/u, "");
}

function assertEmail(value: string, label: string): string {
  if (!value || value.length > 320 || /[\r\n\u0000-\u001f\u007f]/u.test(value) || !/^\S+@\S+\.\S+$/u.test(value)) {
    throw new Error(`${label} must be a valid email address`);
  }
  return value;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character] ?? character);
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number.isFinite(Number(declared)) && Number(declared) > maxBytes) {
    throw new Error("Cloudflare Email Service response exceeds the configured size bound");
  }
  const body = await response.text();
  if (new TextEncoder().encode(body).byteLength > maxBytes) throw new Error("Cloudflare Email Service response exceeds the configured size bound");
  return body;
}

/**
 * Transport-only adapter for Cloudflare Email Service REST v1. It owns no
 * identity or authority and sends exactly one already-admitted verification
 * message per service call.
 */
export class CloudflareEmailVerificationDelivery implements NativeHumanAuthVerificationDelivery {
  private readonly config: Required<Pick<CloudflareEmailVerificationDeliveryConfig, "accountId" | "fromAddress" | "apiToken" | "timeoutMs" | "maxResponseBytes">> & { apiBaseUrl: string };
  private readonly fetchImpl: typeof fetch;

  constructor(options: CloudflareEmailVerificationDeliveryOptions) {
    if (!options.accountId.trim()) throw new Error("Cloudflare Email Service accountId is required");
    if (!options.apiToken.trim()) throw new Error("Cloudflare Email Service API token is required");
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10_000) throw new Error("Cloudflare Email Service timeout is outside its bound");
    if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1_024 || maxResponseBytes > 1_000_000) throw new Error("Cloudflare Email Service response bound is invalid");
    this.config = {
      accountId: options.accountId.trim(),
      fromAddress: assertEmail(options.fromAddress.trim(), "Cloudflare Email Service fromAddress"),
      apiToken: options.apiToken,
      apiBaseUrl: assertSafeHttpsUrl(options.apiBaseUrl ?? DEFAULT_API_BASE, "Cloudflare Email Service apiBaseUrl"),
      timeoutMs,
      maxResponseBytes,
    };
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async sendVerificationCode(input: { recipientEmail: string; code: string; expiresAt: string }): Promise<void> {
    const recipientEmail = assertEmail(input.recipientEmail, "verification recipient");
    if (!/^\d{6}$/u.test(input.code)) throw new Error("verification code must be six digits");
    const expiresAt = new Date(input.expiresAt);
    if (!Number.isFinite(expiresAt.getTime())) throw new Error("verification expiry is invalid");
    const text = `Your PlanLoop verification code is ${input.code}. It expires at ${expiresAt.toISOString()}.`;
    const html = `<p>Your PlanLoop verification code is <strong>${input.code}</strong>.</p><p>It expires at ${expiresAt.toISOString()}.</p>`;
    const url = `${this.config.apiBaseUrl}/accounts/${encodeURIComponent(this.config.accountId)}/email/sending/send`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${this.config.apiToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          to: recipientEmail,
          from: this.config.fromAddress,
          subject: "PlanLoop verification code",
          text,
          html,
        }),
      });
      const body = await readBoundedBody(response, this.config.maxResponseBytes);
      if (response.status >= 300 && response.status < 400) throw new Error("Cloudflare Email Service redirect was rejected");
      let parsed: { success?: boolean } | null = null;
      try { parsed = JSON.parse(body) as { success?: boolean }; } catch { /* status is authoritative for a malformed response */ }
      if (!response.ok || parsed?.success === false) throw new Error("Cloudflare Email Service rejected the verification message");
    } catch {
      // Do not include the recipient, OTP, token, response body, or provider
      // details in the domain error. The caller maps this to a single delivery
      // failure and does not manufacture another challenge.
      throw new CloudDomainError("HUMAN_AUTH_DELIVERY_FAILED", "human verification delivery failed", 503);
    } finally {
      clearTimeout(timeout);
    }
  }

  async sendWorkspaceInvitation(input: {
    recipientEmail: string;
    workspaceName: string;
    role: string;
    invitationUrl: string;
    expiresAt: string;
  }): Promise<void> {
    const recipientEmail = assertEmail(input.recipientEmail, "invitation recipient");
    const workspaceName = input.workspaceName.trim();
    if (!workspaceName || workspaceName.length > 200 || /[\r\n\u0000-\u001f\u007f]/u.test(workspaceName)) throw new Error("invitation workspace name is invalid");
    if (!["workspace_owner", "workspace_admin", "workspace_member"].includes(input.role)) throw new Error("invitation role is invalid");
    const invitationUrl = new URL(input.invitationUrl);
    if (invitationUrl.protocol !== "https:" || invitationUrl.username || invitationUrl.password || invitationUrl.search
      || invitationUrl.pathname !== "/invitation" || !/^#invitationId=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}&token=[A-Za-z0-9_-]{43}$/iu.test(invitationUrl.hash)) {
      throw new Error("invitation URL is invalid");
    }
    const expiresAt = new Date(input.expiresAt);
    if (!Number.isFinite(expiresAt.getTime())) throw new Error("invitation expiry is invalid");
    const roleLabel = input.role.replace(/^workspace_/u, "").replaceAll("_", " ");
    const safeWorkspaceName = escapeHtml(workspaceName);
    const safeRoleLabel = escapeHtml(roleLabel);
    const text = `You were invited to join ${workspaceName} on PlanLoop as a ${roleLabel}. Accept this invitation: ${invitationUrl.toString()}\n\nThis invitation expires at ${expiresAt.toISOString()}. If you were not expecting it, you can ignore this email.`;
    const html = `<p>You were invited to join <strong>${safeWorkspaceName}</strong> on PlanLoop as a ${safeRoleLabel}.</p><p><a href="${escapeHtml(invitationUrl.toString())}">Accept invitation</a></p><p>This invitation expires at ${expiresAt.toISOString()}. If you were not expecting it, you can ignore this email.</p>`;
    const url = `${this.config.apiBaseUrl}/accounts/${encodeURIComponent(this.config.accountId)}/email/sending/send`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${this.config.apiToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          to: recipientEmail,
          from: this.config.fromAddress,
          subject: `PlanLoop workspace invitation: ${workspaceName}`,
          text,
          html,
        }),
      });
      const body = await readBoundedBody(response, this.config.maxResponseBytes);
      if (response.status >= 300 && response.status < 400) throw new Error("Cloudflare Email Service redirect was rejected");
      let parsed: { success?: boolean } | null = null;
      try { parsed = JSON.parse(body) as { success?: boolean }; } catch { /* status is authoritative for a malformed response */ }
      if (!response.ok || parsed?.success === false) throw new Error("Cloudflare Email Service rejected the invitation message");
    } catch {
      // Never include the recipient, bearer invitation token, response body, or provider details in errors.
      throw new CloudDomainError("INVITATION_DELIVERY_FAILED", "workspace invitation delivery failed", 503);
    } finally {
      clearTimeout(timeout);
    }
  }
}
