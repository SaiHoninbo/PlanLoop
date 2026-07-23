import type { ControlAuthoritySnapshot } from "@planloop/shared-contracts";
import { ControlledAuthorityError, parseAuthorityResponse } from "./controlledAuthority.js";

export interface ControlPlaneClient {
  introspectCapability(token: string): Promise<ControlAuthoritySnapshot>;
}

export class HttpControlPlaneClient implements ControlPlaneClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 5_000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async introspectCapability(token: string): Promise<ControlAuthoritySnapshot> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/control-capabilities/introspect`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "{}",
        signal: controller.signal,
      });
      if (!response.ok) {
        let code = "AUTHORITY_REJECTED";
        try {
          const body = await response.json() as { error?: unknown };
          if (typeof body.error === "string" && /^[A-Z0-9_]+$/.test(body.error)) code = body.error;
        } catch {
          // Do not expose response content or the capability on failure.
        }
        throw new ControlledAuthorityError(code, "Control authority rejected the capability.", response.status >= 500 ? 503 : 401);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ControlledAuthorityError("AUTHORITY_RESPONSE_INVALID", "Control authority response is invalid.", 503);
      }
      return parseAuthorityResponse(payload);
    } catch (error) {
      if (error instanceof ControlledAuthorityError) throw error;
      if (controller.signal.aborted) {
        throw new ControlledAuthorityError("CONTROL_PLANE_TIMEOUT", "Control authority request timed out.", 503);
      }
      throw new ControlledAuthorityError("CONTROL_PLANE_UNAVAILABLE", "Control authority is unavailable.", 503);
    } finally {
      clearTimeout(timeout);
    }
  }
}
