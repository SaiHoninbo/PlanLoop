import assert from "node:assert/strict";
import test from "node:test";
import { HttpControlPlaneClient } from "../src/controlPlaneClient.js";
import { ControlledAuthorityError } from "../src/controlledAuthority.js";
import { buildPlatformCapabilityUsageEventsV1 } from "../src/index.js";

const EVENT = {
  requestId: "66666666-6666-4666-8666-666666666666",
  capabilityId: "LOCAL_REPO_READONLY",
  runtimeId: "planloop-mcp",
  operationId: "mcp.read_file",
  eventType: "USED" as const,
  result: "SUCCEEDED" as const,
};

test("runtime usage projection requires observed tool results and respects mapped demand", () => {
  assert.deepEqual(buildPlatformCapabilityUsageEventsV1({
    operationId: "mcp.read_file",
    unmetCapabilityIds: [],
    observedResultKind: "success",
    responseStatus: 200,
  }), [{ capabilityId: "LOCAL_REPO_READONLY", eventType: "USED", result: "SUCCEEDED" }]);
  assert.deepEqual(buildPlatformCapabilityUsageEventsV1({
    operationId: "mcp.read_file",
    unmetCapabilityIds: [],
    responseStatus: 200,
  }), []);
  assert.deepEqual(buildPlatformCapabilityUsageEventsV1({
    operationId: "mcp.read_file",
    unmetCapabilityIds: ["LOCAL_REPO_READONLY"],
    responseStatus: 200,
  }), [{ capabilityId: "LOCAL_REPO_READONLY", eventType: "UNMET_DEMAND", result: "DENIED" }]);
  assert.deepEqual(buildPlatformCapabilityUsageEventsV1({
    operationId: "mcp.unknown",
    unmetCapabilityIds: [],
    observedResultKind: "success",
    responseStatus: 200,
  }), []);
});

test("runtime usage client reports a mapped result with its short-lived bearer", async () => {
  let captured: { url: string; init?: RequestInit } | undefined;
  const trace: Array<Record<string, unknown>> = [];
  const client = new HttpControlPlaneClient("https://cloud.example", 1_000, async (input, init) => {
    captured = { url: String(input), init };
    return new Response(null, { status: 201 });
  });

  await client.recordCapabilityUsageEvent("short-lived-capability", EVENT, {
    requestId: EVENT.requestId,
    channel: { write: event => trace.push(event as unknown as Record<string, unknown>), flush() {}, close() {} },
  } as never);

  assert.equal(captured?.url, "https://cloud.example/v1/control-capabilities/usage-events");
  assert.equal(captured?.init?.method, "POST");
  assert.equal(new Headers(captured?.init?.headers).get("authorization"), "Bearer short-lived-capability");
  assert.deepEqual(JSON.parse(String(captured?.init?.body)), EVENT);
  assert.deepEqual(trace.map(event => event.stage), ["capability.usage.attempted", "capability.usage.result"]);
  assert.equal(trace[1]?.error_code, null);
});

test("runtime usage client retries transient Cloud failures with the same idempotency identity", async () => {
  let attempts = 0;
  const requestBodies: string[] = [];
  const trace: Array<Record<string, unknown>> = [];
  const client = new HttpControlPlaneClient("https://cloud.example", 1_000, async (_input, init) => {
    attempts += 1;
    requestBodies.push(String(init?.body));
    return attempts === 1
      ? new Response(null, { status: 503 })
      : new Response(null, { status: 201 });
  });

  await client.recordCapabilityUsageEvent("short-lived-capability", EVENT, {
    requestId: EVENT.requestId,
    channel: { write: event => trace.push(event as unknown as Record<string, unknown>), flush() {}, close() {} },
  } as never);

  assert.equal(attempts, 2);
  assert.deepEqual(requestBodies, [JSON.stringify(EVENT), JSON.stringify(EVENT)]);
  assert.deepEqual(trace.map(event => event.stage), [
    "capability.usage.attempted",
    "capability.usage.result",
    "capability.usage.attempted",
    "capability.usage.result",
  ]);
  assert.equal(trace[1]?.http_status, 503);
  assert.equal(trace[3]?.error_code, null);
});

test("runtime usage client surfaces Cloud rejection and traces the boundary", async () => {
  let attempts = 0;
  const trace: Array<Record<string, unknown>> = [];
  const client = new HttpControlPlaneClient("https://cloud.example", 1_000, async () => {
    attempts += 1;
    return new Response(JSON.stringify({ error: "CAPABILITY_OPERATION_UNMAPPED" }), {
      status: 409,
      headers: { "content-type": "application/json" },
    });
  });

  let rejection: unknown;
  try {
    await client.recordCapabilityUsageEvent("short-lived-capability", EVENT, {
      requestId: EVENT.requestId,
      channel: { write: event => trace.push(event as unknown as Record<string, unknown>), flush() {}, close() {} },
    } as never);
  } catch (error) {
    rejection = error;
  }
  assert.ok(rejection instanceof ControlledAuthorityError);
  assert.equal(rejection.code, "UNPARSEABLE");
  assert.equal(rejection.httpStatus, 403);
  assert.equal(attempts, 1);

  assert.deepEqual(trace.map(event => event.stage), ["capability.usage.attempted", "capability.usage.result"]);
  assert.equal(trace[1]?.error_code, "UNPARSEABLE");
});
