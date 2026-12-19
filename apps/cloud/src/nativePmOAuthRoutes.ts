import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { CloudDomainError } from "./errors.js";
import {
  assertNativePmConsentTransaction,
  completeNativePmToken,
  refreshNativePmToken,
  revokeNativePmBearer,
  startNativeHumanAuthorization,
  type NativeHumanAuthRuntime,
} from "./nativeHumanAuthService.js";
import {
  CODEX_PM_CLIENT_ID,
  NATIVE_PM_CLIENT_IDS,
  NATIVE_PM_CONSENT_PATH,
  NATIVE_PM_OAUTH_SCOPE,
  WORKSPACE_MCP_OAUTH_SCOPE,
  isNativeMcpGrant,
  type NativeMcpScope,
  isNativePmClientRedirect,
  nativePmAuthorizationCallback,
  nativePmAuthorizationServerMetadata,
} from "./nativePmOAuth.js";

const state = z.string().min(1).max(2_048).regex(/^[^\u0000-\u001f\u007f]+$/u);
const callbackFields = z.object({
  client_id: z.enum(NATIVE_PM_CLIENT_IDS),
  redirect_uri: z.string().min(1).max(2_048),
  state,
});
// The authorize route uses this partial parse to decide whether an OAuth error can be safely redirected.
// The full authorization schema below rejects extra fields after validating the same callback pair.
const callback = callbackFields.refine(({ client_id, redirect_uri }) => isNativePmClientRedirect(client_id, redirect_uri));
const authorization = callbackFields.extend({
  resource: z.string().min(1).max(512),
  response_type: z.literal("code"),
  code_challenge: z.string().min(43).max(128),
  code_challenge_method: z.literal("S256"),
  scope: z.string().max(128).refine(isNativeMcpGrant),
  // ChatGPT sends an optional language preference. It does not affect authorization.
  ui_locales: z.string().max(128).regex(/^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*(?: [A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*)*$/u).optional(),
}).strict().refine(({ client_id, redirect_uri }) => isNativePmClientRedirect(client_id, redirect_uri));
const authorizationCode = z.object({
  grant_type: z.literal("authorization_code"),
  client_id: z.enum(NATIVE_PM_CLIENT_IDS),
  redirect_uri: z.string().min(1).max(2_048),
  resource: z.string().min(1).max(512),
  code: z.string().min(1).max(4_096),
  code_verifier: z.string().min(43).max(128),
}).strict().refine(({ client_id, redirect_uri }) => isNativePmClientRedirect(client_id, redirect_uri));
const refresh = z.object({
  grant_type: z.literal("refresh_token"),
  client_id: z.enum(NATIVE_PM_CLIENT_IDS),
  resource: z.string().min(1).max(512).optional(),
  refresh_token: z.string().min(1).max(8_192),
  scope: z.string().max(128).refine(isNativeMcpGrant).optional(),
}).strict();
const token = z.union([authorizationCode, refresh]);
const revocation = z.object({
  client_id: z.enum(NATIVE_PM_CLIENT_IDS),
  token: z.string().min(1).max(8_192),
  token_type_hint: z.enum(["access_token", "refresh_token"]).optional(),
}).strict();
const consent = z.object({ transaction_id: z.string().min(1).max(1024), state }).strict();

function parseForm(body: unknown): Record<string, string> {
  if (typeof body !== "string") throw new CloudDomainError("INVALID_REQUEST", "a form body is required", 400);
  const values = new URLSearchParams(body);
  if (new Set(values.keys()).size !== [...values.keys()].length) {
    throw new CloudDomainError("INVALID_REQUEST", "form fields must occur once", 400);
  }
  return Object.fromEntries(values);
}

function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

function consentHeaders(reply: FastifyReply, redirectUri?: string): FastifyReply {
  const callback = redirectUri ? ` ${redirectUri}` : "";
  return reply.header("referrer-policy", "no-referrer")
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", `default-src 'none'; form-action 'self'${callback}; frame-ancestors 'none'; base-uri 'none'`)
    .type("text/html; charset=utf-8");
}

function consentPage(transactionId: string, stateValue: string, offlineAccess: boolean, scope: NativeMcpScope, clientName: string): string {
  const binding = `<input type="hidden" name="transaction_id" value="${escapeHtml(transactionId)}"><input type="hidden" name="state" value="${escapeHtml(stateValue)}">`;
  const renewal = offlineAccess
    ? "<p>This connection can renew the same permissions for up to seven days. You can disconnect it in the client that initiated the connection.</p>"
    : '<label><input type="checkbox" name="pm_renewal" value="approve"> Stay connected with these permissions for up to seven days.</label>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Authorize ${escapeHtml(clientName)} in PlanLoop</title></head><body><main>
<h1>Authorize ${escapeHtml(clientName)} in PlanLoop</h1>
<p>${escapeHtml(clientName)} can read your PlanLoop workspaces and engineering work context, create a work draft, and append revisions. Repository access and execution still require their own authorization.</p>
${scope === WORKSPACE_MCP_OAUTH_SCOPE ? `<p>${escapeHtml(clientName)} can also list and create Projects and Cards and delete selected Cards in workspaces you can access. It can read files and work status from a repository already bound to an active Desktop session when your workspace policy allows it.</p>` : ""}
<form method="post" action="/v1/auth/human/password" autocomplete="on">${binding}
<label>Email <input type="email" name="email" required maxlength="320" autocomplete="username"></label>
<label>Password <input type="password" name="password" required maxlength="512" autocomplete="current-password"></label>
${renewal}
<button type="submit" name="pm_consent" value="approve">Sign in and authorize</button></form>
<form method="post" action="/v1/auth/pm/cancel">${binding}<button type="submit">Cancel</button></form></main></body></html>`;
}

export function registerNativePmOAuthRoutes(app: FastifyInstance, runtime: NativeHumanAuthRuntime | undefined): void {
  if (!runtime || !runtime.passwordAuth || !runtime.pmTokenRevocations) return;
  const resources = [runtime.config.pmOAuthResource, runtime.config.workspaceMcpOAuthResource].filter((value): value is string => Boolean(value));
  if (!resources.length) return;
  const scopes = [
    ...(runtime.config.pmOAuthResource ? [NATIVE_PM_OAUTH_SCOPE] : []),
    ...(runtime.config.workspaceMcpOAuthResource ? [WORKSPACE_MCP_OAUTH_SCOPE] : []),
  ] as NativeMcpScope[];
  const { issuer } = runtime.config;

  app.get("/.well-known/oauth-authorization-server", async (_request, reply) => {
    return reply.header("cache-control", "no-store").send(nativePmAuthorizationServerMetadata(issuer, scopes));
  });

  app.get("/v1/auth/pm/authorize", async (request, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    const trusted = callback.safeParse(request.query);
    if (!trusted.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      const query = authorization.parse(request.query);
      if (!resources.includes(query.resource)) return reply.redirect(nativePmAuthorizationCallback(issuer, query.redirect_uri, query.state, { error: "invalid_target" }));
      const result = await startNativeHumanAuthorization(runtime, {
        responseType: query.response_type, clientId: query.client_id, redirectUri: query.redirect_uri,
        scope: query.scope, state: query.state, resource: query.resource,
        codeChallenge: query.code_challenge, codeChallengeMethod: query.code_challenge_method,
      });
      return reply.redirect(result.authorizationUrl);
    } catch (error) {
      const code = error instanceof CloudDomainError && error.httpStatus >= 500 ? "temporarily_unavailable" : "invalid_request";
      return reply.redirect(nativePmAuthorizationCallback(issuer, trusted.data.redirect_uri, trusted.data.state, { error: code }));
    }
  });

  app.get(NATIVE_PM_CONSENT_PATH, async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const query = consent.parse(request.query);
      const transaction = await assertNativePmConsentTransaction(runtime, query.transaction_id, query.state);
      const clientName = transaction.clientId === CODEX_PM_CLIENT_ID ? "Codex" : "ChatGPT";
      return consentHeaders(reply, transaction.redirectUri).send(consentPage(query.transaction_id, query.state, transaction.offlineAccess, transaction.scope, clientName));
    } catch {
      return consentHeaders(reply).code(400).send("PlanLoop could not verify this authorization request. Start again from your MCP client.");
    }
  });

  app.post("/v1/auth/pm/cancel", async (request, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    try {
      const body = consent.parse(parseForm(request.body));
      const transaction = await assertNativePmConsentTransaction(runtime, body.transaction_id, body.state);
      return reply.redirect(nativePmAuthorizationCallback(issuer, transaction.redirectUri, body.state, { error: "access_denied" }));
    } catch {
      return reply.code(400).send({ error: "invalid_request" });
    }
  });

  app.post("/v1/auth/pm/token", async (request, reply) => {
    reply.header("cache-control", "no-store").header("pragma", "no-cache");
    try {
      const body = token.parse(parseForm(request.body));
      if (body.resource !== undefined && !resources.includes(body.resource)) return reply.code(400).send({ error: "invalid_target" });
      if (body.grant_type === "refresh_token") {
        return reply.send(await refreshNativePmToken(runtime, {
          clientId: body.client_id, resource: body.resource, refreshToken: body.refresh_token, scope: body.scope,
        }));
      }
      return reply.send(await completeNativePmToken(runtime, {
        grantType: body.grant_type, clientId: body.client_id, redirectUri: body.redirect_uri,
        code: body.code, codeVerifier: body.code_verifier, resource: body.resource,
      }));
    } catch (error) {
      if (error instanceof CloudDomainError && error.httpStatus >= 500) return reply.code(503).send({ error: "temporarily_unavailable" });
      const code = error instanceof z.ZodError || (error instanceof CloudDomainError && error.httpStatus === 400) ? "invalid_request" : "invalid_grant";
      return reply.code(400).send({ error: code });
    }
  });

  app.post("/v1/auth/pm/revoke", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const body = revocation.parse(parseForm(request.body));
      await revokeNativePmBearer(runtime, body.client_id, body.token);
      return reply.code(200).send();
    } catch (error) {
      if (error instanceof z.ZodError || (error instanceof CloudDomainError && error.httpStatus === 400)) return reply.code(400).send({ error: "invalid_request" });
      return reply.code(503).send({ error: "temporarily_unavailable" });
    }
  });
}
