import { EngineeringIntentCloudClient } from "./engineeringIntentCloudClient.js";

const MAX_ASSERTION_BYTES = 16 * 1024;

export function createCloudflareAccessEngineeringIntentClient(
  baseUrl: string,
  assertion: string,
  fetchImpl: typeof fetch = fetch,
): EngineeringIntentCloudClient {
  if (typeof assertion !== "string" || assertion.length === 0 || Buffer.byteLength(assertion, "utf8") > MAX_ASSERTION_BYTES
      || assertion.split(".").length !== 3 || /\s/u.test(assertion)) {
    throw new Error("A signed Cloudflare Access assertion is required for local PM calls");
  }
  return new EngineeringIntentCloudClient({
    baseUrl,
    fetchImpl: async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.delete("authorization");
      headers.set("cf-access-jwt-assertion", assertion);
      return fetchImpl(input, { ...init, headers, credentials: "omit", redirect: "error" });
    },
  });
}
