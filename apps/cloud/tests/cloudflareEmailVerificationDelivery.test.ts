import { describe, expect, it, vi } from "vitest";
import { CloudflareEmailVerificationDelivery } from "../src/cloudflareEmailVerificationDelivery.js";

function delivery(fetchImpl: typeof fetch) {
  return new CloudflareEmailVerificationDelivery({
    accountId: "account-123",
    fromAddress: "no-reply@example.test",
    apiToken: "deployment-secret-that-must-not-escape",
    apiBaseUrl: "https://api.example.test/client/v4",
    fetchImpl,
  });
}

describe("Cloudflare Email Service verification transport", () => {
  it("sends one bounded transport-only verification message", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("manual");
      expect(init?.headers).toMatchObject({
        authorization: "Bearer deployment-secret-that-must-not-escape",
        "content-type": "application/json",
      });
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ to: "operator@example.test", from: "no-reply@example.test", subject: "PlanLoop verification code" });
      expect(body.text).toContain("123456");
      return new Response(JSON.stringify({ success: true, result: { delivered: ["operator@example.test"] } }), { status: 200 });
    });

    await delivery(fetchImpl).sendVerificationCode({ recipientEmail: "operator@example.test", code: "123456", expiresAt: "2026-09-17T00:00:00.000Z" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://api.example.test/client/v4/accounts/account-123/email/sending/send");
  });

  it("maps provider rejection, redirects, malformed input, and timeout to one safe domain error", async () => {
    const rejected = delivery(vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ success: false }), { status: 400 })));
    await expect(rejected.sendVerificationCode({ recipientEmail: "operator@example.test", code: "123456", expiresAt: "2026-09-17T00:00:00.000Z" })).rejects.toMatchObject({ code: "HUMAN_AUTH_DELIVERY_FAILED", httpStatus: 503 });

    const redirect = delivery(vi.fn<typeof fetch>(async () => new Response("", { status: 302, headers: { location: "https://attacker.example" } })));
    await expect(redirect.sendVerificationCode({ recipientEmail: "operator@example.test", code: "123456", expiresAt: "2026-09-17T00:00:00.000Z" })).rejects.toMatchObject({ code: "HUMAN_AUTH_DELIVERY_FAILED" });

    await expect(rejected.sendVerificationCode({ recipientEmail: "operator@example.test", code: "not-a-code", expiresAt: "2026-09-17T00:00:00.000Z" })).rejects.toThrow();
  });

  it("rejects unsafe transport configuration", () => {
    expect(() => new CloudflareEmailVerificationDelivery({ accountId: "account", fromAddress: "no-reply@example.test", apiToken: "x", apiBaseUrl: "http://api.example.test" })).toThrowError(/HTTPS/);
    expect(() => new CloudflareEmailVerificationDelivery({ accountId: "account", fromAddress: "no-reply@example.test", apiToken: "x", timeoutMs: 11_000 })).toThrowError(/timeout/);
  });
});
