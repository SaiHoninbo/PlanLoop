import { describe, expect, it } from "vitest";
import {
  capabilityAnalyticsRetentionPolicyFromEnvironment,
  capabilityUsageEventExpiry,
  DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY,
  PlatformCapabilityUsageAnalyticsService,
} from "../src/platformCapabilityUsageAnalyticsService.js";

const OCCURRED_AT = new Date("2026-12-16T12:30:00.000Z");
const DAY = 24 * 60 * 60 * 1_000;

function retentionPurgeFixture(eventCount: number, aggregateCount = 0) {
  const events = Array.from({ length: eventCount }, (_, index) => ({
    id: `event-${index + 1}`,
    organizationId: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    capabilityId: "LOCAL_REPO_READONLY",
    source: "PLANLOOP_MCP_RUNTIME",
    eventType: "USED",
    result: "SUCCEEDED",
    occurredAt: new Date("2026-06-01T00:00:00.000Z"),
  }));
  const aggregates = Array.from({ length: aggregateCount }, (_, index) => ({ id: `aggregate-${index + 1}` }));
  let offset = 0;
  let aggregateOffset = 0;
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const limit = Number(values.at(-1));
      if (strings.join("").includes('"PlatformCapabilityUsageAggregate"')) {
        return aggregates.slice(aggregateOffset, aggregateOffset + limit);
      }
      return events.slice(offset, offset + limit);
    },
    platformCapabilityUsageAggregate: {
      upsert: async () => undefined,
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        aggregateOffset += where.id.in.length;
        return { count: where.id.in.length };
      },
    },
    platformCapabilityUsageEvent: {
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        offset += where.id.in.length;
        return { count: where.id.in.length };
      },
    },
  };
  const prisma = {
    $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    platformCapabilityUsageEvent: {
      findFirst: async () => offset < events.length ? { id: events[offset]!.id } : null,
    },
    platformCapabilityUsageAggregate: {
      findFirst: async () => aggregateOffset < aggregates.length ? { id: aggregates[aggregateOffset]!.id } : null,
    },
  };
  return {
    service: new PlatformCapabilityUsageAnalyticsService(prisma as never),
    get offset() { return offset; },
    get aggregateOffset() { return aggregateOffset; },
  };
}

describe("capability analytics retention", () => {
  it("uses the approved default 90/180/365 day policy", () => {
    expect(DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY).toEqual({
      rawUsageEventDays: 90,
      unmetDemandDays: 180,
      anonymousAggregateDays: 365,
    });
    expect(capabilityUsageEventExpiry("USED", OCCURRED_AT).getTime()).toBe(OCCURRED_AT.getTime() + 90 * DAY);
    expect(capabilityUsageEventExpiry("RECOMMENDED", OCCURRED_AT).getTime()).toBe(OCCURRED_AT.getTime() + 90 * DAY);
    expect(capabilityUsageEventExpiry("UNMET_DEMAND", OCCURRED_AT).getTime()).toBe(OCCURRED_AT.getTime() + 180 * DAY);
  });

  it("loads centrally configured day values and validates their ordering", () => {
    expect(capabilityAnalyticsRetentionPolicyFromEnvironment({} as NodeJS.ProcessEnv)).toEqual(DEFAULT_CAPABILITY_ANALYTICS_RETENTION_POLICY);
    expect(capabilityAnalyticsRetentionPolicyFromEnvironment({
      PLANLOOP_CAPABILITY_ANALYTICS_RAW_RETENTION_DAYS: "60",
      PLANLOOP_CAPABILITY_ANALYTICS_UNMET_RETENTION_DAYS: "120",
      PLANLOOP_CAPABILITY_ANALYTICS_AGGREGATE_RETENTION_DAYS: "240",
    } as NodeJS.ProcessEnv)).toEqual({ rawUsageEventDays: 60, unmetDemandDays: 120, anonymousAggregateDays: 240 });
    expect(() => capabilityAnalyticsRetentionPolicyFromEnvironment({
      PLANLOOP_CAPABILITY_ANALYTICS_RAW_RETENTION_DAYS: "90",
      PLANLOOP_CAPABILITY_ANALYTICS_UNMET_RETENTION_DAYS: "180",
      PLANLOOP_CAPABILITY_ANALYTICS_AGGREGATE_RETENTION_DAYS: "90",
    } as NodeJS.ProcessEnv)).toThrow("aggregate retention must be at least as long as raw event retention");
  });

  it("uses one injected policy for runtime configuration", () => {
    const policy = { rawUsageEventDays: 30, unmetDemandDays: 60, anonymousAggregateDays: 120 };
    expect(capabilityUsageEventExpiry("USED", OCCURRED_AT, policy).getTime()).toBe(OCCURRED_AT.getTime() + 30 * DAY);
    expect(capabilityUsageEventExpiry("UNMET_DEMAND", OCCURRED_AT, policy).getTime()).toBe(OCCURRED_AT.getTime() + 60 * DAY);
  });

  it("rejects invalid retention policy values", () => {
    expect(() => capabilityUsageEventExpiry("USED", OCCURRED_AT, { rawUsageEventDays: 0, unmetDemandDays: 180, anonymousAggregateDays: 365 })).toThrow("retention policy is invalid");
  });

  it("reports and drains an expired backlog across bounded purge runs", async () => {
    const fixture = retentionPurgeFixture(3, 3);
    const first = await fixture.service.purgeExpiredAnalytics({ now: OCCURRED_AT.getTime(), batchSize: 1, maxBatches: 1 });
    expect(first).toMatchObject({ deletedEventCount: 1, deletedAggregateCount: 1, hasMoreExpired: true });
    const second = await fixture.service.purgeExpiredAnalytics({ now: OCCURRED_AT.getTime(), batchSize: 1, maxBatches: 5 });
    expect(second).toMatchObject({ deletedEventCount: 2, deletedAggregateCount: 2, hasMoreExpired: false });
    expect(fixture.offset).toBe(3);
    expect(fixture.aggregateOffset).toBe(3);
  });
});
