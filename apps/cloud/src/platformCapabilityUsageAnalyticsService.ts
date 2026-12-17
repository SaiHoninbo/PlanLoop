import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { CAPABILITY_OPERATION_RUNTIME_IDS, requiredCapabilitiesForOperation } from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CAPABILITY_ID = /^[A-Za-z][A-Za-z0-9._:-]{1,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
export const MAX_RUNTIME_REPORTED_EVENTS_PER_SESSION = 1_000;
export const MAX_CLOUD_OBSERVED_EVENTS_PER_WORKSPACE_UTC_DAY = 10_000;

export interface CapabilityAnalyticsRetentionPolicy {
  rawUsageEventDays: number;
  unmetDemandDays: number;
  /** Workspace-scoped rollups remove actor/session/repository/goal/request identifiers. */
  anonymousAggregateDays: number;
}

export const DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY: Readonly<CapabilityAnalyticsRetentionPolicy> = Object.freeze({
  rawUsageEventDays: 90,
  unmetDemandDays: 180,
  anonymousAggregateDays: 365,
});

export function capabilityAnalyticsRetentionPolicyFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): Readonly<CapabilityAnalyticsRetentionPolicy> {
  const readDays = (name: string, fallback: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    if (!/^[1-9][0-9]{0,2}$/u.test(raw)) {
      throw new CloudDomainError("CAPABILITY_ANALYTICS_RETENTION_POLICY_INVALID", `${name} must be an integer from 1 to 365`, 500);
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value > 365) {
      throw new CloudDomainError("CAPABILITY_ANALYTICS_RETENTION_POLICY_INVALID", `${name} must be an integer from 1 to 365`, 500);
    }
    return value;
  };
  const policy = Object.freeze({
    rawUsageEventDays: readDays("PLANLOOP_CAPABILITY_ANALYTICS_RAW_RETENTION_DAYS", DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY.rawUsageEventDays),
    unmetDemandDays: readDays("PLANLOOP_CAPABILITY_ANALYTICS_UNMET_RETENTION_DAYS", DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY.unmetDemandDays),
    anonymousAggregateDays: readDays("PLANLOOP_CAPABILITY_ANALYTICS_AGGREGATE_RETENTION_DAYS", DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY.anonymousAggregateDays),
  });
  if (policy.anonymousAggregateDays < Math.max(policy.rawUsageEventDays, policy.unmetDemandDays)) {
    throw new CloudDomainError("CAPABILITY_ANALYTICS_RETENTION_POLICY_INVALID", "aggregate retention must be at least as long as raw event retention", 500);
  }
  return policy;
}

export function capabilityUsageEventExpiry(
  eventType: PlatformCapabilityUsageEventTypeV1,
  occurredAt: Date,
  policy: Readonly<CapabilityAnalyticsRetentionPolicy> = DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY,
): Date {
  const retentionDays = eventType === "UNMET_DEMAND" ? policy.unmetDemandDays : policy.rawUsageEventDays;
  if (!Number.isSafeInteger(policy.rawUsageEventDays) || policy.rawUsageEventDays < 1 || policy.rawUsageEventDays > 365
    || !Number.isSafeInteger(policy.unmetDemandDays) || policy.unmetDemandDays < 1 || policy.unmetDemandDays > 365
    || !Number.isSafeInteger(policy.anonymousAggregateDays) || policy.anonymousAggregateDays < Math.max(policy.rawUsageEventDays, policy.unmetDemandDays) || policy.anonymousAggregateDays > 365
    || !Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
    throw new CloudDomainError("CAPABILITY_ANALYTICS_RETENTION_POLICY_INVALID", "capability analytics retention policy is invalid", 500);
  }
  const expiresAt = new Date(occurredAt.getTime() + retentionDays * 24 * 60 * 60 * 1_000);
  if (!Number.isFinite(expiresAt.getTime())) throw new CloudDomainError("CAPABILITY_USAGE_TIME_INVALID", "capability event expiration is invalid", 400);
  return expiresAt;
}

const CLOUD_OBSERVED_EVENT_SOURCES = [
  "PLANLOOP_CLOUD_RUNTIME",
  "PLANLOOP_CLOUD_VERIFIED_COMPANION",
  "CLOUD_CAPABILITY_RECOMMENDATION",
] as const;

export type PlatformCapabilityUsageEventTypeV1 = "USED" | "UNMET_DEMAND" | "RECOMMENDED";
export type PlatformCapabilityUsageResultV1 = "SUCCEEDED" | "FAILED" | "DENIED" | "SHOWN";

export interface RecordPlatformCapabilityRuntimeEventInput {
  organizationId: string;
  workspaceId: string;
  capabilityId: string;
  runtimeId: string;
  operationId: string;
  eventType: "USED" | "UNMET_DEMAND";
  result: "SUCCEEDED" | "FAILED" | "DENIED";
  sessionId: string;
  repositoryId: string;
  goalRef: string;
  requestId: string;
  now?: number;
}

export interface RecordPlatformCapabilityCloudRuntimeEventInput {
  organizationId: string;
  workspaceId: string;
  capabilityId: string;
  operationId: string;
  eventType: "USED" | "UNMET_DEMAND";
  result: "SUCCEEDED" | "FAILED" | "DENIED";
  actorUserId: string;
  requestId: string;
  now?: number;
}

/** Cloud-only Companion events derived from an admitted terminal receipt or a verified policy denial. */
export interface RecordVerifiedCompanionCapabilityEventInput {
  organizationId: string;
  workspaceId: string;
  actorUserId: string;
  sessionId: string;
  repositoryId: string;
  goalRef: string;
  requestId: string;
  receiptDigest: string;
  eventType: "USED" | "UNMET_DEMAND";
  result: "SUCCEEDED" | "FAILED" | "DENIED";
  now?: number;
}

export interface WorkspaceCapabilityAnalyticsV1 {
  contractVersion: 1;
  source: "CLOUD_OBSERVED_USAGE_ANALYTICS_V1";
  totalsTrust: "CLOUD_OBSERVED";
  organizationId: string;
  workspaceId: string;
  windowDays: 7 | 30 | 90 | 365;
  from: string;
  asOf: string;
  totals: {
    used: number;
    succeeded: number;
    failed: number;
    unmetDemand: number;
    recommended: number;
  };
  capabilities: readonly {
    capabilityId: string;
    used: number;
    succeeded: number;
    failed: number;
    unmetDemand: number;
    recommended: number;
  }[];
  runtimeReportedUnverified: {
    trust: "UNVERIFIED_RUNTIME_REPORTS";
    totals: {
      used: number;
      succeeded: number;
      failed: number;
      unmetDemand: number;
    };
    capabilities: readonly {
      capabilityId: string;
      used: number;
      succeeded: number;
      failed: number;
      unmetDemand: number;
    }[];
  };
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function assertScope(organizationId: string, workspaceId: string): void {
  if (!UUID.test(organizationId) || !UUID.test(workspaceId)) {
    throw new CloudDomainError("CAPABILITY_USAGE_SCOPE_INVALID", "capability analytics scope is invalid", 400);
  }
}

function assertEventInput(input: RecordPlatformCapabilityRuntimeEventInput): void {
  assertScope(input.organizationId, input.workspaceId);
  if (!CAPABILITY_ID.test(input.capabilityId)
    || !/^[A-Za-z][A-Za-z0-9._:-]{2,159}$/u.test(input.operationId)
    || !/^[A-Za-z][A-Za-z0-9._:-]{1,127}$/u.test(input.runtimeId)
    || !UUID.test(input.sessionId)
    || !UUID.test(input.repositoryId)
    || !UUID.test(input.requestId)
    || input.goalRef.length < 1 || input.goalRef.length > 256) {
    throw new CloudDomainError("CAPABILITY_USAGE_EVENT_INVALID", "capability runtime event identity is invalid", 400);
  }
  const required = requiredCapabilitiesForOperation(input.operationId);
  if (!required?.includes(input.capabilityId as never)) {
    throw new CloudDomainError("CAPABILITY_OPERATION_UNMAPPED", "runtime usage operation does not map to the reported capability", 409);
  }
  const mappedRuntimes: readonly string[] = CAPABILITY_OPERATION_RUNTIME_IDS[input.operationId as keyof typeof CAPABILITY_OPERATION_RUNTIME_IDS];
  if (!mappedRuntimes?.includes(input.runtimeId)) {
    throw new CloudDomainError("CAPABILITY_RUNTIME_OPERATION_UNMAPPED", "runtime usage operation is not mapped to the reported runtime", 409);
  }
  if (input.runtimeId !== "planloop-mcp" && input.runtimeId !== "codex-companion") {
    throw new CloudDomainError("CAPABILITY_RUNTIME_REPORTER_UNSUPPORTED", "runtime usage event reporter is unsupported", 409);
  }
  if ((input.eventType === "USED" && input.result !== "SUCCEEDED" && input.result !== "FAILED")
    || (input.eventType === "UNMET_DEMAND" && input.result !== "DENIED")) {
    throw new CloudDomainError("CAPABILITY_USAGE_RESULT_INVALID", "capability event type and result do not match", 400);
  }
}

export class PlatformCapabilityUsageAnalyticsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly isCapabilitySelectable?: (capabilityId: string, now: number) => Promise<boolean>,
    private readonly retentionPolicy: Readonly<CapabilityAnalyticsRetentionPolicy> = DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY,
  ) {}

  async recordRuntimeEvent(input: RecordPlatformCapabilityRuntimeEventInput): Promise<{
    eventId: string;
    eventDigest: string;
    occurredAt: string;
    idempotent: boolean;
  }> {
    assertEventInput(input);
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new CloudDomainError("CAPABILITY_USAGE_TIME_INVALID", "capability event time is invalid", 400);
    const occurredAt = new Date(now);
    const source = input.runtimeId === "codex-companion"
      ? "PLANLOOP_DESKTOP_COMPANION_BRIDGE"
      : "PLANLOOP_MCP_RUNTIME";
    const sourceEventKey = digest({
      source,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      requestId: input.requestId,
      capabilityId: input.capabilityId,
      eventType: input.eventType,
    });
    return this.writeEvent({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      capabilityId: input.capabilityId,
      runtimeId: input.runtimeId,
      operationId: input.operationId,
      eventType: input.eventType,
      result: input.result,
      source,
      actorUserId: null,
      sessionId: input.sessionId,
      repositoryId: input.repositoryId,
      goalRef: input.goalRef,
      requestId: input.requestId,
      sourceEventKey,
      occurredAt,
      expiresAt: capabilityUsageEventExpiry(input.eventType, occurredAt, this.retentionPolicy),
    });
  }

  /** Records outcomes at the Cloud operation boundary, where the result is observed by the service. */
  async recordCloudRuntimeEvent(input: RecordPlatformCapabilityCloudRuntimeEventInput): Promise<{
    eventId: string;
    eventDigest: string;
    occurredAt: string;
    idempotent: boolean;
  }> {
    assertScope(input.organizationId, input.workspaceId);
    if (!UUID.test(input.actorUserId)
      || !input.requestId || input.requestId.length > 256
      || !CAPABILITY_ID.test(input.capabilityId)
      || !/^[A-Za-z][A-Za-z0-9._:-]{2,159}$/u.test(input.operationId)) {
      throw new CloudDomainError("CAPABILITY_USAGE_EVENT_INVALID", "Cloud capability event identity is invalid", 400);
    }
    const required = requiredCapabilitiesForOperation(input.operationId);
    if (!required?.includes(input.capabilityId as never)) {
      throw new CloudDomainError("CAPABILITY_OPERATION_UNMAPPED", "Cloud usage operation does not map to the reported capability", 409);
    }
    const runtimeId = "planloop-cloud";
    const mappedRuntimes: readonly string[] = CAPABILITY_OPERATION_RUNTIME_IDS[input.operationId as keyof typeof CAPABILITY_OPERATION_RUNTIME_IDS];
    if (!mappedRuntimes?.includes(runtimeId)) {
      throw new CloudDomainError("CAPABILITY_RUNTIME_OPERATION_UNMAPPED", "Cloud does not implement the reported capability operation", 409);
    }
    if ((input.eventType === "USED" && input.result !== "SUCCEEDED" && input.result !== "FAILED")
      || (input.eventType === "UNMET_DEMAND" && input.result !== "DENIED")) {
      throw new CloudDomainError("CAPABILITY_USAGE_RESULT_INVALID", "capability event type and result do not match", 400);
    }
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new CloudDomainError("CAPABILITY_USAGE_TIME_INVALID", "capability event time is invalid", 400);
    const occurredAt = new Date(now);
    const source = "PLANLOOP_CLOUD_RUNTIME";
    const sourceEventKey = digest({
      source,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      requestId: input.requestId,
      capabilityId: input.capabilityId,
      operationId: input.operationId,
      eventType: input.eventType,
    });
    return this.writeEvent({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      capabilityId: input.capabilityId,
      runtimeId,
      operationId: input.operationId,
      eventType: input.eventType,
      result: input.result,
      source,
      actorUserId: input.actorUserId,
      sessionId: null,
      repositoryId: null,
      goalRef: null,
      requestId: input.requestId,
      sourceEventKey,
      occurredAt,
      expiresAt: capabilityUsageEventExpiry(input.eventType, occurredAt, this.retentionPolicy),
    });
  }

  /**
   * Records Companion usage only after a Cloud route has verified the matching
   * execution-job terminal receipt or rejected a signed admission for the
   * LOCAL_SOURCE_WRITE policy. This keeps the owner bearer in Desktop and the
   * Companion IPC free of Cloud credentials.
   */
  async recordVerifiedCompanionCapabilityEvent(input: RecordVerifiedCompanionCapabilityEventInput): Promise<{
    eventId: string;
    eventDigest: string;
    occurredAt: string;
    idempotent: boolean;
  }> {
    assertScope(input.organizationId, input.workspaceId);
    if (!UUID.test(input.actorUserId)
      || !UUID.test(input.sessionId)
      || !UUID.test(input.repositoryId)
      || !UUID.test(input.goalRef)
      || typeof input.requestId !== "string" || input.requestId.length === 0 || input.requestId.length > 256
      || !DIGEST.test(input.receiptDigest)) {
      throw new CloudDomainError("CAPABILITY_USAGE_EVENT_INVALID", "verified Companion event receipt is invalid", 400);
    }
    const capabilityId = "LOCAL_SOURCE_WRITE";
    const operationId = "runtime.source_mutation";
    const required = requiredCapabilitiesForOperation(operationId);
    const runtimes: readonly string[] = CAPABILITY_OPERATION_RUNTIME_IDS[operationId];
    if (!required?.includes(capabilityId as never) || !runtimes.includes("codex-companion")) {
      throw new CloudDomainError("CAPABILITY_RUNTIME_OPERATION_UNMAPPED", "Companion does not implement the verified source-mutation operation", 409);
    }
    if ((input.eventType === "USED" && input.result !== "SUCCEEDED" && input.result !== "FAILED")
      || (input.eventType === "UNMET_DEMAND" && input.result !== "DENIED")) {
      throw new CloudDomainError("CAPABILITY_USAGE_RESULT_INVALID", "verified Companion event type and result do not match", 400);
    }
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new CloudDomainError("CAPABILITY_ANALYTICS_TIME_INVALID", "capability event time is invalid", 400);
    const occurredAt = new Date(now);
    const source = "PLANLOOP_CLOUD_VERIFIED_COMPANION";
    const sourceEventKey = digest({
      source,
      runtimeId: "codex-companion",
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      sessionId: input.sessionId,
      repositoryId: input.repositoryId,
      goalRef: input.goalRef,
      requestId: input.requestId,
      receiptDigest: input.receiptDigest,
      capabilityId,
      operationId,
      eventType: input.eventType,
      result: input.result,
    });
    return this.writeEvent({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      capabilityId,
      runtimeId: "codex-companion",
      operationId,
      eventType: input.eventType,
      result: input.result,
      source,
      actorUserId: input.actorUserId,
      sessionId: input.sessionId,
      repositoryId: input.repositoryId,
      goalRef: input.goalRef,
      requestId: input.requestId,
      sourceEventKey,
      occurredAt,
      expiresAt: capabilityUsageEventExpiry(input.eventType, occurredAt, this.retentionPolicy),
    });
  }

  async readWorkspaceAnalytics(input: {
    organizationId: string;
    workspaceId: string;
    windowDays?: 7 | 30 | 90 | 365;
    now?: number;
  }): Promise<WorkspaceCapabilityAnalyticsV1> {
    assertScope(input.organizationId, input.workspaceId);
    const windowDays = input.windowDays ?? 30;
    if (windowDays !== 7 && windowDays !== 30 && windowDays !== 90 && windowDays !== 365) {
      throw new CloudDomainError("CAPABILITY_ANALYTICS_WINDOW_INVALID", "analytics window must be 7, 30, 90, or 365 days", 400);
    }
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new CloudDomainError("CAPABILITY_ANALYTICS_TIME_INVALID", "analytics time is invalid", 400);
    const fromMs = now - windowDays * 24 * 60 * 60 * 1_000;
    const db = this.prisma as any;
    const [eventGroups, aggregateGroups] = await db.$transaction(async (tx: any) => Promise.all([
      tx.platformCapabilityUsageEvent.groupBy({
        by: ["source", "capabilityId", "eventType", "result"],
        where: {
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          occurredAt: { gte: new Date(fromMs), lte: new Date(now) },
          ...(windowDays === 365 ? {} : { expiresAt: { gt: new Date(now) } }),
        },
        _count: { _all: true },
      }),
      tx.platformCapabilityUsageAggregate.groupBy({
        by: ["source", "capabilityId", "eventType", "result"],
        where: {
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          bucketStart: { gte: new Date(fromMs), lte: new Date(now) },
          expiresAt: { gt: new Date(now) },
        },
        _sum: { eventCount: true },
      }),
    ]), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }) as [
      Array<{ source: string; capabilityId: string; eventType: string; result: string; _count: { _all: number } }>,
      Array<{ source: string; capabilityId: string; eventType: string; result: string; _sum: { eventCount: number | null } }>,
    ];
    const groups = [
      ...eventGroups,
      ...aggregateGroups.map(group => ({
        source: group.source,
        capabilityId: group.capabilityId,
        eventType: group.eventType,
        result: group.result,
        _count: { _all: Number(group._sum.eventCount ?? 0) },
      })),
    ];
    const rows = new Map<string, { used: number; succeeded: number; failed: number; unmetDemand: number; recommended: number }>();
    const totals = { used: 0, succeeded: 0, failed: 0, unmetDemand: 0, recommended: 0 };
    const runtimeRows = new Map<string, { used: number; succeeded: number; failed: number; unmetDemand: number }>();
    const runtimeTotals = { used: 0, succeeded: 0, failed: 0, unmetDemand: 0 };
    for (const group of groups) {
      const count = Number(group._count?._all);
      if (!Number.isSafeInteger(count) || count < 0 || !CAPABILITY_ID.test(group.capabilityId)) continue;
      const authoritative = group.source === "PLANLOOP_CLOUD_RUNTIME"
        || group.source === "PLANLOOP_CLOUD_VERIFIED_COMPANION"
        || group.source === "CLOUD_CAPABILITY_RECOMMENDATION";
      const runtimeReported = group.source === "PLANLOOP_MCP_RUNTIME"
        || group.source === "PLANLOOP_DESKTOP_COMPANION_BRIDGE";
      if (!authoritative && !runtimeReported) continue;

      if (authoritative) {
        const current = rows.get(group.capabilityId) ?? { used: 0, succeeded: 0, failed: 0, unmetDemand: 0, recommended: 0 };
        if (group.eventType === "USED" && group.result === "SUCCEEDED") {
          current.used += count;
          current.succeeded += count;
          totals.used += count;
          totals.succeeded += count;
        } else if (group.eventType === "USED" && group.result === "FAILED") {
          current.used += count;
          current.failed += count;
          totals.used += count;
          totals.failed += count;
        } else if (group.eventType === "UNMET_DEMAND" && group.result === "DENIED") {
          current.unmetDemand += count;
          totals.unmetDemand += count;
        } else if (group.eventType === "RECOMMENDED" && group.result === "SHOWN") {
          current.recommended += count;
          totals.recommended += count;
        }
        rows.set(group.capabilityId, current);
        continue;
      }

      // Readonly-bearer runtime submissions are useful telemetry, but their
      // event outcome and runtime label are caller-reported. Keep them visible
      // in a separately marked projection; never blend them into authoritative
      // usage or recommendation inputs.
      const current = runtimeRows.get(group.capabilityId) ?? { used: 0, succeeded: 0, failed: 0, unmetDemand: 0 };
      if (group.eventType === "USED" && group.result === "SUCCEEDED") {
        current.used += count;
        current.succeeded += count;
        runtimeTotals.used += count;
        runtimeTotals.succeeded += count;
      } else if (group.eventType === "USED" && group.result === "FAILED") {
        current.used += count;
        current.failed += count;
        runtimeTotals.used += count;
        runtimeTotals.failed += count;
      } else if (group.eventType === "UNMET_DEMAND" && group.result === "DENIED") {
        current.unmetDemand += count;
        runtimeTotals.unmetDemand += count;
      }
      runtimeRows.set(group.capabilityId, current);
    }
    const capabilities = [...rows.entries()]
      .map(([capabilityId, counts]) => ({ capabilityId, ...counts }))
      .sort((left, right) => right.used - left.used || right.unmetDemand - left.unmetDemand || left.capabilityId.localeCompare(right.capabilityId));
    return {
      contractVersion: 1,
      source: "CLOUD_OBSERVED_USAGE_ANALYTICS_V1",
      totalsTrust: "CLOUD_OBSERVED",
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      windowDays,
      from: new Date(fromMs).toISOString(),
      asOf: new Date(now).toISOString(),
      totals,
      capabilities,
      runtimeReportedUnverified: {
        trust: "UNVERIFIED_RUNTIME_REPORTS",
        totals: runtimeTotals,
        capabilities: [...runtimeRows.entries()]
          .map(([capabilityId, counts]) => ({ capabilityId, ...counts }))
          .sort((left, right) => right.used - left.used || right.unmetDemand - left.unmetDemand || left.capabilityId.localeCompare(right.capabilityId)),
      },
    };
  }

  async recommendWorkspaceCapabilities(input: {
    organizationId: string;
    workspaceId: string;
    actorUserId: string;
    requestId: string;
    enabledCapabilityIds: readonly string[];
    now?: number;
  }): Promise<{
    contractVersion: 1;
    source: "CLOUD_UNMET_DEMAND";
    windowDays: 30;
    recommendations: readonly { capabilityId: string; unmetDemandCount: number; lastUnmetAt: string }[];
  }> {
    assertScope(input.organizationId, input.workspaceId);
    if (!UUID.test(input.actorUserId)) throw new CloudDomainError("CAPABILITY_RECOMMENDATION_ACTOR_INVALID", "recommendation actor is invalid", 400);
    if (typeof input.requestId !== "string" || input.requestId.length === 0 || input.requestId.length > 256) {
      throw new CloudDomainError("CAPABILITY_RECOMMENDATION_REQUEST_INVALID", "recommendation request identity is invalid", 400);
    }
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new CloudDomainError("CAPABILITY_ANALYTICS_TIME_INVALID", "analytics time is invalid", 400);
    const from = new Date(now - 30 * 24 * 60 * 60 * 1_000);
    const db = this.prisma as any;
    const groups = await db.platformCapabilityUsageEvent.groupBy({
      by: ["capabilityId"],
      where: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        source: { in: ["PLANLOOP_CLOUD_RUNTIME", "PLANLOOP_CLOUD_VERIFIED_COMPANION"] },
        eventType: "UNMET_DEMAND",
        result: "DENIED",
        occurredAt: { gte: from, lte: new Date(now) },
        expiresAt: { gt: new Date(now) },
      },
      _count: { _all: true },
      _max: { occurredAt: true },
    }) as Array<{ capabilityId: string; _count: { _all: number }; _max: { occurredAt: Date | null } }>;
    const enabled = new Set(input.enabledCapabilityIds);
    const candidates = groups
      .filter(group => Number.isSafeInteger(group._count?._all) && group._count._all > 0 && group._max?.occurredAt instanceof Date && !enabled.has(group.capabilityId))
      .sort((left, right) => right._count._all - left._count._all || left.capabilityId.localeCompare(right.capabilityId));
    const recommendations: Array<{ capabilityId: string; unmetDemandCount: number; lastUnmetAt: string }> = [];
    let recommendationLedgerFull = false;
    for (const candidate of candidates) {
      if (!this.isCapabilitySelectable || !await this.isCapabilitySelectable(candidate.capabilityId, now)) continue;
      const lastUnmetAt = candidate._max.occurredAt!.toISOString();
      const sourceEventKey = digest({
        source: "CLOUD_CAPABILITY_RECOMMENDATION",
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        capabilityId: candidate.capabilityId,
        actorUserId: input.actorUserId,
        requestId: input.requestId,
      });
      if (!recommendationLedgerFull) {
        try {
          await this.writeEvent({
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            capabilityId: candidate.capabilityId,
            runtimeId: "planloop-cloud",
            operationId: "cloud.capability_recommendation",
            eventType: "RECOMMENDED",
            result: "SHOWN",
            source: "CLOUD_CAPABILITY_RECOMMENDATION",
            actorUserId: input.actorUserId,
            sessionId: null,
            repositoryId: null,
            goalRef: null,
            // Recommendation rows intentionally omit the raw request id; the
            // request remains bound into sourceEventKey for retry idempotency.
            requestId: null,
            sourceEventKey,
            occurredAt: new Date(now),
            expiresAt: capabilityUsageEventExpiry("RECOMMENDED", new Date(now), this.retentionPolicy),
          });
        } catch (error) {
          if (!(error instanceof CloudDomainError)
            || error.code !== "CAPABILITY_USAGE_WORKSPACE_DAILY_QUOTA_EXCEEDED") throw error;
          // Recommendations remain available when their best-effort analytics
          // ledger reaches its daily bound.
          recommendationLedgerFull = true;
        }
      }
      recommendations.push({
        capabilityId: candidate.capabilityId,
        unmetDemandCount: candidate._count._all,
        lastUnmetAt,
      });
    }
    return { contractVersion: 1, source: "CLOUD_UNMET_DEMAND", windowDays: 30, recommendations };
  }

  /**
   * Rolls expired raw events into identifier-free daily counts, then removes the
   * raw rows. The caller owns scheduling and must keep this disabled until the
   * applicable data-retention authorization is active.
   */
  async purgeExpiredAnalytics(input: {
    now?: number;
    batchSize?: number;
    maxBatches?: number;
  } = {}): Promise<{
    aggregatedEventCount: number;
    discardedPastAggregateRetentionCount: number;
    deletedEventCount: number;
    deletedAggregateCount: number;
    hasMoreExpired: boolean;
  }> {
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new CloudDomainError("CAPABILITY_ANALYTICS_TIME_INVALID", "analytics time is invalid", 400);
    const nowDate = new Date(now);
    capabilityUsageEventExpiry("USED", nowDate, this.retentionPolicy);
    const batchSize = input.batchSize ?? 1_000;
    const maxBatches = input.maxBatches ?? 10;
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 5_000
      || !Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 100) {
      throw new CloudDomainError("CAPABILITY_ANALYTICS_RETENTION_BATCH_INVALID", "retention batch limits are invalid", 400);
    }
    const db = this.prisma as any;
    let aggregatedEventCount = 0;
    let discardedPastAggregateRetentionCount = 0;
    let deletedEventCount = 0;
    let deletedAggregateCount = 0;
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const result = await db.$transaction(async (tx: any) => {
        const expired = await tx.$queryRaw<Array<{
          id: string;
          organizationId: string;
          workspaceId: string;
          capabilityId: string;
          source: string;
          eventType: string;
          result: string;
          occurredAt: Date;
        }>>`SELECT "id", "organizationId", "workspaceId", "capabilityId", "source", "eventType", "result", "occurredAt"
           FROM "PlatformCapabilityUsageEvent"
           WHERE "expiresAt" <= ${nowDate}
           ORDER BY "expiresAt" ASC, "id" ASC
           LIMIT ${batchSize}
           FOR UPDATE SKIP LOCKED`;
        if (expired.length === 0) return { aggregatedEventCount: 0, discardedPastAggregateRetentionCount: 0, deletedEventCount: 0, batchSize: 0 };

        const groups = new Map<string, {
          organizationId: string;
          workspaceId: string;
          capabilityId: string;
          source: string;
          eventType: string;
          result: string;
          bucketStart: Date;
          eventCount: number;
        }>();
        for (const event of expired) {
          const occurredAt = new Date(event.occurredAt);
          const bucketStart = new Date(Date.UTC(occurredAt.getUTCFullYear(), occurredAt.getUTCMonth(), occurredAt.getUTCDate()));
          const key = [event.organizationId, event.workspaceId, event.capabilityId, bucketStart.toISOString(), event.source, event.eventType, event.result].join("\u001f");
          const group = groups.get(key) ?? {
            organizationId: event.organizationId,
            workspaceId: event.workspaceId,
            capabilityId: event.capabilityId,
            source: event.source,
            eventType: event.eventType,
            result: event.result,
            bucketStart,
            eventCount: 0,
          };
          group.eventCount += 1;
          groups.set(key, group);
        }

        let batchAggregatedEventCount = 0;
        let batchDiscardedPastAggregateRetentionCount = 0;
        for (const group of groups.values()) {
          const expiresAt = new Date(group.bucketStart.getTime() + this.retentionPolicy.anonymousAggregateDays * 24 * 60 * 60 * 1_000);
          if (expiresAt <= nowDate) {
            batchDiscardedPastAggregateRetentionCount += group.eventCount;
            continue;
          }
          await tx.platformCapabilityUsageAggregate.upsert({
            where: {
              organizationId_workspaceId_capabilityId_bucketStart_source_eventType_result: {
                organizationId: group.organizationId,
                workspaceId: group.workspaceId,
                capabilityId: group.capabilityId,
                bucketStart: group.bucketStart,
                source: group.source,
                eventType: group.eventType,
                result: group.result,
              },
            },
            create: {
              id: randomUUID(),
              ...group,
              expiresAt,
            },
            update: { eventCount: { increment: group.eventCount } },
          });
          batchAggregatedEventCount += group.eventCount;
        }
        const expiredEventIds = (expired as Array<{ id: string }>).map((event: { id: string }) => event.id);
        const deleted = await tx.platformCapabilityUsageEvent.deleteMany({
          where: { id: { in: expiredEventIds }, expiresAt: { lte: nowDate } },
        });
        return {
          aggregatedEventCount: batchAggregatedEventCount,
          discardedPastAggregateRetentionCount: batchDiscardedPastAggregateRetentionCount,
          deletedEventCount: deleted.count,
          batchSize: expired.length,
        };
      });
      aggregatedEventCount += result.aggregatedEventCount;
      discardedPastAggregateRetentionCount += result.discardedPastAggregateRetentionCount;
      deletedEventCount += result.deletedEventCount;
      if (result.batchSize < batchSize) break;
    }
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const result = await db.$transaction(async (tx: any) => {
        const expired = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id"
           FROM "PlatformCapabilityUsageAggregate"
           WHERE "expiresAt" <= ${nowDate}
           ORDER BY "expiresAt" ASC, "id" ASC
           LIMIT ${batchSize}
           FOR UPDATE SKIP LOCKED`;
        if (expired.length === 0) return { deletedCount: 0, batchSize: 0 };
        const deleted = await tx.platformCapabilityUsageAggregate.deleteMany({
          where: { id: { in: expired.map((row: { id: string }) => row.id) }, expiresAt: { lte: nowDate } },
        });
        return { deletedCount: deleted.count, batchSize: expired.length };
      });
      deletedAggregateCount += result.deletedCount;
      if (result.batchSize < batchSize) break;
    }
    const [remainingEvents, remainingAggregates] = await Promise.all([
      db.platformCapabilityUsageEvent.findFirst({ where: { expiresAt: { lte: nowDate } }, select: { id: true } }),
      db.platformCapabilityUsageAggregate.findFirst({ where: { expiresAt: { lte: nowDate } }, select: { id: true } }),
    ]);
    return {
      aggregatedEventCount,
      discardedPastAggregateRetentionCount,
      deletedEventCount,
      deletedAggregateCount,
      hasMoreExpired: Boolean(remainingEvents || remainingAggregates),
    };
  }

  private async writeEvent(input: {
    organizationId: string;
    workspaceId: string;
    capabilityId: string;
    runtimeId: string;
    operationId: string;
    eventType: PlatformCapabilityUsageEventTypeV1;
    result: PlatformCapabilityUsageResultV1;
    source: "PLANLOOP_MCP_RUNTIME" | "PLANLOOP_DESKTOP_COMPANION_BRIDGE" | "PLANLOOP_CLOUD_RUNTIME" | "PLANLOOP_CLOUD_VERIFIED_COMPANION" | "CLOUD_CAPABILITY_RECOMMENDATION";
    actorUserId: string | null;
    sessionId: string | null;
    repositoryId: string | null;
    goalRef: string | null;
    requestId: string | null;
    sourceEventKey: string;
    occurredAt: Date;
    expiresAt: Date;
  }): Promise<{ eventId: string; eventDigest: string; occurredAt: string; idempotent: boolean }> {
    if (!DIGEST.test(input.sourceEventKey)) throw new CloudDomainError("CAPABILITY_USAGE_EVENT_INVALID", "capability source key is invalid", 400);
    const eventDigest = digest({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      capabilityId: input.capabilityId,
      runtimeId: input.runtimeId,
      operationId: input.operationId,
      eventType: input.eventType,
      result: input.result,
      source: input.source,
      actorUserId: input.actorUserId,
      sessionId: input.sessionId,
      repositoryId: input.repositoryId,
      goalRef: input.goalRef,
      requestId: input.requestId,
      sourceEventKey: input.sourceEventKey,
      occurredAt: input.occurredAt.toISOString(),
      expiresAt: input.expiresAt.toISOString(),
    });
    const db = this.prisma as any;
    const eventData = {
      id: randomUUID(),
      ...input,
      eventDigest,
    };
    const rowSelect = { id: true, eventDigest: true, occurredAt: true };
    const existingSelect = {
      ...rowSelect,
      expiresAt: true,
      organizationId: true,
      workspaceId: true,
      capabilityId: true,
      runtimeId: true,
      operationId: true,
      eventType: true,
      result: true,
      source: true,
      actorUserId: true,
      sessionId: true,
      repositoryId: true,
      goalRef: true,
      requestId: true,
    };
    const sameEventIdentity = (existing: any) => existing
      && existing.organizationId === input.organizationId
      && existing.workspaceId === input.workspaceId
      && existing.capabilityId === input.capabilityId
      && existing.runtimeId === input.runtimeId
      && existing.operationId === input.operationId
      && existing.eventType === input.eventType
      && existing.result === input.result
      && existing.source === input.source
      && existing.actorUserId === input.actorUserId
      && existing.sessionId === input.sessionId
      && existing.repositoryId === input.repositoryId
      && existing.goalRef === input.goalRef
      && existing.requestId === input.requestId;
    const sameEvent = (existing: any) => sameEventIdentity(existing)
      && existing.occurredAt?.getTime() === input.occurredAt.getTime()
      && existing.expiresAt?.getTime() === input.expiresAt.getTime();
    const idempotentEvent = (existing: any) => sameEvent(existing)
      || (input.source === "CLOUD_CAPABILITY_RECOMMENDATION" && sameEventIdentity(existing));
    const idempotentResult = (existing: any) => ({
      eventId: existing.id,
      eventDigest: existing.eventDigest,
      occurredAt: existing.occurredAt.toISOString(),
      idempotent: true,
    });
    const createdResult = (created: any) => ({
      eventId: created.id,
      eventDigest: created.eventDigest,
      occurredAt: created.occurredAt.toISOString(),
      idempotent: false,
    });

    if (input.sessionId !== null) {
      const cloudObserved = CLOUD_OBSERVED_EVENT_SOURCES.includes(input.source as typeof CLOUD_OBSERVED_EVENT_SOURCES[number]);
      const dayStart = new Date(Date.UTC(
        input.occurredAt.getUTCFullYear(),
        input.occurredAt.getUTCMonth(),
        input.occurredAt.getUTCDate(),
      ));
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1_000);
      const cloudQuotaLockKey = `platform-capability-usage-cloud:${input.organizationId}:${input.workspaceId}:${dayStart.toISOString()}`;
      try {
        return await db.$transaction(async (tx: any) => {
          // Serialize per-session writers across Cloud instances so concurrent
          // requests cannot all observe a count below the bound and overrun it.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`platform-capability-usage:${input.organizationId}:${input.workspaceId}:${input.sessionId}`}, 0))`;
          if (cloudObserved) {
            // Cloud-observed Companion receipts have a second workspace/day
            // bound. Session is locked first; no writer takes these locks in reverse order.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${cloudQuotaLockKey}, 0))`;
          }
          const existing = await tx.platformCapabilityUsageEvent.findUnique({
            where: { sourceEventKey: input.sourceEventKey },
            select: existingSelect,
          });
          if (existing) {
            if (idempotentEvent(existing)) return idempotentResult(existing);
            throw new CloudDomainError("CAPABILITY_USAGE_EVENT_IDEMPOTENCY_CONFLICT", "runtime event identity was reused with different content", 409);
          }

          const session = await tx.controlSession.findUnique({
            where: { id: input.sessionId },
            select: { createdAt: true },
          });
          if (!session?.createdAt || Number.isNaN(new Date(session.createdAt).getTime())) {
            throw new CloudDomainError("CAPABILITY_USAGE_SESSION_NOT_FOUND", "runtime event session is unavailable", 409);
          }
          const sessionEventCount = await tx.platformCapabilityUsageEvent.count({
            where: {
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              sessionId: input.sessionId,
              occurredAt: { gte: session.createdAt },
            },
          });
          if (sessionEventCount >= MAX_RUNTIME_REPORTED_EVENTS_PER_SESSION) {
            throw new CloudDomainError("CAPABILITY_USAGE_SESSION_QUOTA_EXCEEDED", "runtime event limit for this session has been reached", 429);
          }
          if (cloudObserved) {
            const workspaceEventCount = await tx.platformCapabilityUsageEvent.count({
              where: {
                organizationId: input.organizationId,
                workspaceId: input.workspaceId,
                source: { in: CLOUD_OBSERVED_EVENT_SOURCES },
                occurredAt: { gte: dayStart, lt: dayEnd },
              },
            });
            if (workspaceEventCount >= MAX_CLOUD_OBSERVED_EVENTS_PER_WORKSPACE_UTC_DAY) {
              throw new CloudDomainError("CAPABILITY_USAGE_WORKSPACE_DAILY_QUOTA_EXCEEDED", "Cloud analytics event limit for this workspace has been reached", 429);
            }
          }

          const created = await tx.platformCapabilityUsageEvent.create({ data: eventData, select: rowSelect });
          return createdResult(created);
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          const existing = await db.platformCapabilityUsageEvent.findUnique({
            where: { sourceEventKey: input.sourceEventKey },
            select: existingSelect,
          });
          if (idempotentEvent(existing)) return idempotentResult(existing);
        }
        throw error;
      }
    }

    if (input.sessionId === null && CLOUD_OBSERVED_EVENT_SOURCES.includes(input.source as typeof CLOUD_OBSERVED_EVENT_SOURCES[number])) {
      const dayStart = new Date(Date.UTC(
        input.occurredAt.getUTCFullYear(),
        input.occurredAt.getUTCMonth(),
        input.occurredAt.getUTCDate(),
      ));
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1_000);
      const quotaLockKey = `platform-capability-usage-cloud:${input.organizationId}:${input.workspaceId}:${dayStart.toISOString()}`;
      try {
        return await db.$transaction(async (tx: any) => {
          // Serialize Cloud and recommendation appends for this workspace/day
          // across Cloud instances, then check idempotency before the quota.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${quotaLockKey}, 0))`;
          const existing = await tx.platformCapabilityUsageEvent.findUnique({
            where: { sourceEventKey: input.sourceEventKey },
            select: existingSelect,
          });
          if (existing) {
            if (idempotentEvent(existing)) return idempotentResult(existing);
            throw new CloudDomainError("CAPABILITY_USAGE_EVENT_IDEMPOTENCY_CONFLICT", "Cloud event identity was reused with different content", 409);
          }

          const workspaceEventCount = await tx.platformCapabilityUsageEvent.count({
            where: {
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              source: { in: CLOUD_OBSERVED_EVENT_SOURCES },
              occurredAt: { gte: dayStart, lt: dayEnd },
            },
          });
          if (workspaceEventCount >= MAX_CLOUD_OBSERVED_EVENTS_PER_WORKSPACE_UTC_DAY) {
            throw new CloudDomainError("CAPABILITY_USAGE_WORKSPACE_DAILY_QUOTA_EXCEEDED", "Cloud analytics event limit for this workspace has been reached", 429);
          }

          const created = await tx.platformCapabilityUsageEvent.create({ data: eventData, select: rowSelect });
          return createdResult(created);
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          const existing = await db.platformCapabilityUsageEvent.findUnique({
            where: { sourceEventKey: input.sourceEventKey },
            select: existingSelect,
          });
          if (idempotentEvent(existing)) return idempotentResult(existing);
        }
        throw error;
      }
    }

    try {
      const created = await db.platformCapabilityUsageEvent.create({
        data: eventData,
        select: rowSelect,
      });
      return createdResult(created);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await db.platformCapabilityUsageEvent.findUnique({
          where: { sourceEventKey: input.sourceEventKey },
          select: existingSelect,
        });
        if (idempotentEvent(existing)) return idempotentResult(existing);
      }
      throw error;
    }
  }
}
