import { describe, expect, it } from "vitest";
import {
  computeVideoCoverage,
  parseVideoUnderstandingRequest,
  parseVideoUnderstandingResult,
  stableVideoUnderstandingSerialization,
} from "../src/videoUnderstanding.js";

const completeCoverage = {
  linkResolved: true,
  pageText: true,
  mediaResolved: true,
  audioTranscript: true,
  screenOcr: true,
};

function result(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: 1,
    source: "douyin",
    sourceUrl: "https://www.douyin.com/video/123456789",
    canonicalUrl: "https://www.douyin.com/video/123456789",
    videoId: "123456789",
    metadata: { title: "A title", hashtags: ["demo"] },
    speech: [{ startSeconds: 0, endSeconds: 1, text: "hello" }],
    screenText: [{ timestampSeconds: 0.5, text: "hello" }],
    mergedTranscript: "hello",
    coverage: completeCoverage,
    evidence: [{ kind: "page", source: "fixture" }],
    warnings: [],
    ...overrides,
  };
}

describe("Video Understanding shared contract", () => {
  it("normalizes a strict request URL", () => {
    expect(parseVideoUnderstandingRequest({ url: " https://v.douyin.com/abc/ " })).toEqual({
      url: "https://v.douyin.com/abc/",
    });
  });

  it("rejects unknown request fields and unsafe URL forms", () => {
    expect(() => parseVideoUnderstandingRequest({ url: "https://v.douyin.com/a", extra: true })).toThrow();
    expect(() => parseVideoUnderstandingRequest({ url: "file:///tmp/video" })).toThrow();
    expect(() => parseVideoUnderstandingRequest({ url: "https://user:pass@v.douyin.com/a" })).toThrow();
    expect(() => parseVideoUnderstandingRequest({ url: "https://v.douyin.com/a#fragment" })).toThrow();
  });

  it("derives complete instead of trusting a supplied flag", () => {
    expect(computeVideoCoverage({ ...completeCoverage, screenOcr: false })).toEqual({
      ...completeCoverage,
      screenOcr: false,
      complete: false,
    });
    const parsed = parseVideoUnderstandingResult(result({ coverage: { ...completeCoverage, complete: false } }));
    expect(parsed.coverage.complete).toBe(true);
  });

  it("rejects metadata-only and malformed timestamp results", () => {
    expect(parseVideoUnderstandingResult(result({ coverage: { ...completeCoverage, audioTranscript: false } })).coverage.complete).toBe(false);
    expect(() => parseVideoUnderstandingResult(result({ speech: [{ startSeconds: 2, endSeconds: 1, text: "bad" }] }))).toThrow();
    expect(() => parseVideoUnderstandingResult(result({ sourceUrl: "https://example.com/video" }))).toThrow();
    expect(() => parseVideoUnderstandingResult(result({ sourceUrl: "https://evil.douyin.com/video/123" }))).toThrow();
    expect(() => parseVideoUnderstandingResult(result({ canonicalUrl: "https://evil.douyin.com/video/123" }))).toThrow();
  });

  it("serializes the same result deterministically", () => {
    const first = parseVideoUnderstandingResult(result());
    const second = parseVideoUnderstandingResult({ ...result(), metadata: { hashtags: ["demo"], title: "A title" } });
    expect(stableVideoUnderstandingSerialization(first)).toBe(stableVideoUnderstandingSerialization(second));
  });
});
