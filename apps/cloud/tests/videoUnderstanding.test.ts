import { describe, expect, it } from "vitest";
import { buildCloudApp } from "../src/app.js";
import { InMemoryDeviceStore } from "../src/deviceService.js";
import { InMemoryProviderCandidateStore } from "../src/providerBinding.js";
import { createVideoUnderstandingService, VideoAccessDeniedError, type VideoUnderstandingAdapters } from "../src/video/videoUnderstandingService.js";
import { VIDEO_ACCESS_POLICY_BRAND } from "../src/video/videoAccessPolicy.js";

function adapters(overrides: Partial<VideoUnderstandingAdapters> = {}): VideoUnderstandingAdapters {
  return {
    resolve: async (url) => ({ sourceUrl: url, canonicalUrl: "https://www.douyin.com/video/123", videoId: "123" }),
    extractPage: async () => ({ metadata: { title: "Fixture" }, pageText: true, evidence: [{ kind: "page", source: "fixture" }] }),
    resolveMedia: async () => ({ url: "https://203.0.113.20/video.mp4", evidence: { kind: "media", source: "fixture" } }),
    transcribe: async () => ({ succeeded: true, segments: [{ startSeconds: 0, endSeconds: 1, text: "spoken" }], evidence: [{ kind: "speech", source: "fixture" }] }),
    extractScreenText: async () => ({ succeeded: true, segments: [{ timestampSeconds: 0.5, text: "caption" }], evidence: [{ kind: "screen_text", source: "fixture" }] }),
    ...overrides,
  };
}

function appWithService(service = createVideoUnderstandingService(adapters())) {
  return buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: new InMemoryDeviceStore(),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    videoUnderstandingService: service,
    videoAccessPolicy: { mode: "video_capability", authorize: async () => ({ snapshotVersion: 1, authorityId: "capability-1", organizationId: "org-1", workspaceId: "workspace-1", membershipId: "membership-1", deviceId: "device-1", sessionId: "session-1", repositoryId: "repo-1", goalRepoBindingId: "binding-1", goalId: "goal-1", goalVersionId: "goal-version-1", activeGoalRef: "goal-ref-1", authorityRevision: 1, scope: ["video_understanding"], expiresAt: "2099-01-01T00:00:00.000Z" }), [VIDEO_ACCESS_POLICY_BRAND]: true },
  });
}

describe("Video Understanding pipeline and HTTP boundary", () => {
  it("produces a deterministic complete result when all adapters succeed", async () => {
    const service = createVideoUnderstandingService(adapters());
    const result = await service.understand({ url: "https://www.douyin.com/video/123" });
    expect(result.coverage).toEqual({ linkResolved: true, pageText: true, mediaResolved: true, audioTranscript: true, screenOcr: true, complete: true });
    expect(result.mergedTranscript).toBe("spoken\ncaption");
    expect(result.warnings).toEqual([]);
  });

  it("keeps provider partial results truthful", async () => {
    const service = createVideoUnderstandingService(adapters({
      extractScreenText: async () => ({ succeeded: false, segments: [], evidence: [], warning: "fixture OCR unavailable" }),
    }));
    const result = await service.understand({ url: "https://www.douyin.com/video/123" });
    expect(result.coverage.complete).toBe(false);
    expect(result.coverage.screenOcr).toBe(false);
    expect(result.warnings).toContain("fixture OCR unavailable");
  });

  it("rejects resolver identity mismatches", async () => {
    const service = createVideoUnderstandingService(adapters({
      resolve: async (url) => ({ sourceUrl: url, canonicalUrl: "https://www.douyin.com/video/123", videoId: "456" }),
    }));
    await expect(service.understand({ url: "https://www.douyin.com/video/123" })).rejects.toMatchObject({ code: "VIDEO_RESOLUTION_FAILED", httpStatus: 422 });
  });

  it("rejects a resolver that changes the source URL identity", async () => {
    const service = createVideoUnderstandingService(adapters({
      resolve: async () => ({ sourceUrl: "https://v.douyin.com/other", canonicalUrl: "https://www.douyin.com/video/123", videoId: "123" }),
    }));
    await expect(service.understand({ url: "https://www.douyin.com/video/123" })).rejects.toMatchObject({ code: "VIDEO_RESOLUTION_FAILED", httpStatus: 422 });
  });

  it("fails closed when a media adapter returns an unsafe URL", async () => {
    let transcribedMedia: unknown = "unset";
    const service = createVideoUnderstandingService(adapters({
      resolveMedia: async () => ({ url: "https://127.0.0.1/video.mp4", evidence: { kind: "media", source: "fixture" } }),
      transcribe: async (media) => {
        transcribedMedia = media;
        return { succeeded: false, segments: [], evidence: [] };
      },
    }));
    const result = await service.understand({ url: "https://www.douyin.com/video/123" });
    expect(transcribedMedia).toBeNull();
    expect(result.coverage.mediaResolved).toBe(false);
    expect(result.coverage.complete).toBe(false);
    expect(result.warnings).toContain("media resolution failed");
  });

  it("passes bounded fetched media bytes to downstream providers when explicitly configured", async () => {
    let observedBytes: Uint8Array | undefined;
    const service = createVideoUnderstandingService(adapters({
      fetchMedia: async (url) => ({
        finalUrl: url,
        contentType: "video/mp4",
        bytes: new Uint8Array([1, 2, 3]),
        sha256: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
      }),
      transcribe: async (media) => {
        observedBytes = media?.bytes;
        return { succeeded: false, segments: [], evidence: [], warning: "fixture ASR unavailable" };
      },
    }));
    const result = await service.understand({ url: "https://www.douyin.com/video/123" });
    expect(Array.from(observedBytes ?? [])).toEqual([1, 2, 3]);
    expect(result.coverage.mediaResolved).toBe(true);
    expect(result.coverage.complete).toBe(false);
    expect(result.warnings).toContain("fixture ASR unavailable");
  });

  it("fails closed when an injected fetcher returns unsafe or unverifiable output", async () => {
    let observedMedia: unknown = "unset";
    const service = createVideoUnderstandingService(adapters({
      fetchMedia: async () => ({
        finalUrl: "http://127.0.0.1/internal",
        contentType: "video/mp4",
        bytes: new Uint8Array([1]),
        sha256: "not-a-digest",
      }),
      transcribe: async (media) => {
        observedMedia = media;
        return { succeeded: false, segments: [], evidence: [] };
      },
    }));
    const result = await service.understand({ url: "https://www.douyin.com/video/123" });
    expect(observedMedia).toBeNull();
    expect(result.coverage.mediaResolved).toBe(false);
    expect(result.warnings).toContain("media resolution failed");
  });

  it("requires an injected service and readonly access policy", async () => {
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
    });
    const response = await app.inject({ method: "POST", url: "/v1/video/understand", payload: { url: "https://www.douyin.com/video/123" } });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "VIDEO_UNDERSTANDING_UNAVAILABLE" });
    await app.close();
  });

  it("rejects unknown request fields and preserves policy denial", async () => {
    const app = buildCloudApp({
      providerStore: new InMemoryProviderCandidateStore([]),
      deviceStore: new InMemoryDeviceStore(),
      resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner" }),
      videoUnderstandingService: createVideoUnderstandingService(adapters()),
      videoAccessPolicy: { mode: "video_capability", authorize: async () => { throw new VideoAccessDeniedError(); }, [VIDEO_ACCESS_POLICY_BRAND]: true },
    });
    const unknown = await app.inject({ method: "POST", url: "/v1/video/understand", payload: { url: "https://www.douyin.com/video/123", extra: true } });
    expect(unknown.statusCode).toBe(400);
    const deniedResponse = await app.inject({ method: "POST", url: "/v1/video/understand", payload: { url: "https://www.douyin.com/video/123" } });
    expect(deniedResponse.statusCode).toBe(403);
    expect(deniedResponse.json()).toEqual({ error: "VIDEO_ACCESS_DENIED" });
    await app.close();
  });

  it("rejects unsupported sources before invoking the service", async () => {
    const app = appWithService();
    const response = await app.inject({ method: "POST", url: "/v1/video/understand", payload: { url: "https://example.com/video" } });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({ error: "VIDEO_RESOLUTION_FAILED" });
    await app.close();
  });
});
