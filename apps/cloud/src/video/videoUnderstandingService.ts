import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders, RequestOptions } from "node:http";
import { createHash } from "node:crypto";
import {
  computeVideoCoverage,
  parseVideoUnderstandingRequest,
  parseVideoUnderstandingResult,
  VIDEO_UNDERSTANDING_CONTRACT_VERSION,
  type VideoEvidence,
  type VideoMetadata,
  type VideoScreenTextSegment,
  type VideoSpeechSegment,
  type VideoUnderstandingRequest,
  type VideoUnderstandingResult,
} from "@planloop/shared-contracts";
import {
  assertDnsSafeHost,
  assertSafeMediaUrl,
  assertSafeDouyinUrl,
  assertSafeRedirect,
  resolveSafeHost,
  VIDEO_MAX_REDIRECTS,
  VIDEO_MAX_RESPONSE_BYTES,
  VIDEO_REQUEST_TIMEOUT_MS,
} from "./urlSafety.js";
import { isSafeMediaContentType } from "./mediaFetcher.js";
import type { BoundedMedia } from "./mediaFetcher.js";

export interface ReadonlyAccessPolicy {
  authorize(input: { url: string; headers: Record<string, unknown> }): Promise<void> | void;
}

export interface VideoUnderstandingService {
  understand(request: VideoUnderstandingRequest): Promise<VideoUnderstandingResult>;
}

export interface VideoResolution {
  sourceUrl: string;
  canonicalUrl: string;
  videoId: string;
  pageBody?: string;
}

export interface VideoPageExtraction {
  metadata: VideoMetadata;
  pageText: boolean;
  candidateMediaUrl?: string;
  evidence: VideoEvidence[];
}

export interface VideoMedia {
  url: string;
  evidence: VideoEvidence;
  bytes?: Uint8Array;
  contentType?: string;
  sha256?: string;
}

export interface VideoTranscription {
  succeeded: boolean;
  segments: VideoSpeechSegment[];
  evidence: VideoEvidence[];
  warning?: string;
}

export interface VideoScreenText {
  succeeded: boolean;
  segments: VideoScreenTextSegment[];
  evidence: VideoEvidence[];
  warning?: string;
}

export interface VideoUnderstandingAdapters {
  resolve(url: string): Promise<VideoResolution>;
  extractPage(resolution: VideoResolution): Promise<VideoPageExtraction>;
  resolveMedia(resolution: VideoResolution, page: VideoPageExtraction): Promise<VideoMedia | null>;
  fetchMedia?(url: string): Promise<BoundedMedia>;
  transcribe(media: VideoMedia | null): Promise<VideoTranscription>;
  extractScreenText(media: VideoMedia | null): Promise<VideoScreenText>;
}

export class VideoPipelineError extends Error {
  constructor(readonly code: string, message: string, readonly httpStatus = 502) {
    super(message);
    this.name = "VideoPipelineError";
  }
}

export class VideoAccessDeniedError extends Error {
  readonly code = "VIDEO_ACCESS_DENIED";
  readonly httpStatus = 403;

  constructor() {
    super("video access policy denied the request");
    this.name = "VideoAccessDeniedError";
  }
}

interface HttpResponse {
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: string;
}

async function requestOnce(target: URL): Promise<HttpResponse> {
  const resolvedAddress = await resolveSafeHost(target.hostname);
  return new Promise((resolve, reject) => {
    const transport = target.protocol === "https:" ? httpsRequest : httpRequest;
    const options: RequestOptions = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: { accept: "text/html,application/json;q=0.9,*/*;q=0.1", "user-agent": "PlanLoop-VideoFoundation/1.0" },
      timeout: VIDEO_REQUEST_TIMEOUT_MS,
      lookup(hostname, _options, callback) {
        if (hostname.toLowerCase() !== target.hostname.toLowerCase()) {
          callback(new Error("unexpected DNS hostname"), "", 0);
          return;
        }
        callback(null, resolvedAddress.address, resolvedAddress.family);
      },
    };
    const request = transport(options, (response) => {
      const contentLength = response.headers["content-length"];
      if (typeof contentLength === "string" && Number(contentLength) > VIDEO_MAX_RESPONSE_BYTES) {
        request.destroy(new Error("response exceeds the maximum size"));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on("data", (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > VIDEO_MAX_RESPONSE_BYTES) {
          request.destroy(new Error("response exceeds the maximum size"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ statusCode: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}

function parseVideoId(url: URL): string {
  const match = /^\/video\/([A-Za-z0-9_-]{1,128})\/?$/.exec(url.pathname);
  if (!match) throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "canonical Douyin video id is unavailable", 422);
  return match[1];
}

export function createHttpDouyinResolver(): VideoUnderstandingAdapters["resolve"] {
  return async (sourceUrl) => {
    let current = assertSafeDouyinUrl(sourceUrl);
    for (let hop = 0; hop <= VIDEO_MAX_REDIRECTS; hop += 1) {
      await assertDnsSafeHost(current.hostname);
      let response: HttpResponse;
      try {
        response = await requestOnce(current);
      } catch {
        throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "Douyin resolution failed", 502);
      }
      if (response.statusCode >= 300 && response.statusCode < 400) {
        const location = response.headers.location;
        if (typeof location !== "string") throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "redirect location is missing", 502);
        if (hop === VIDEO_MAX_REDIRECTS) throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "redirect limit exceeded", 502);
        current = assertSafeRedirect(current, location);
        continue;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "Douyin returned an unsupported response", 502);
      const canonical = current.pathname.startsWith("/video/") ? current : findCanonicalUrl(response.body);
      const videoId = parseVideoId(canonical);
      return { sourceUrl, canonicalUrl: canonical.toString(), videoId, pageBody: response.body };
    }
    throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "redirect limit exceeded", 502);
  };
}

function findCanonicalUrl(body: string): URL {
  const match = body.match(/https?:\/\/(?:www\.)?douyin\.com\/video\/[A-Za-z0-9_-]{1,128}/i);
  if (!match) throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "canonical Douyin URL is unavailable", 422);
  return assertSafeDouyinUrl(match[0]);
}

function metaContent(body: string, property: string): string | undefined {
  const escaped = property.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");
  const match = body.match(new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`, "i"));
  return match?.[1]?.trim() || undefined;
}

function defaultPageExtractor(resolution: VideoResolution): Promise<VideoPageExtraction> {
  const body = resolution.pageBody ?? "";
  const title = metaContent(body, "og:title") ?? metaContent(body, "title");
  const description = metaContent(body, "description") ?? metaContent(body, "og:description");
  const author = metaContent(body, "author");
  const media = metaContent(body, "og:video") ?? body.match(/<video[^>]+src=["']([^"']+)["']/i)?.[1];
  const pageText = Boolean(title || description || author);
  return Promise.resolve({
    metadata: { title, description, author },
    pageText,
    candidateMediaUrl: media,
    evidence: pageText ? [{ kind: "page", source: "douyin-page" }] : [],
  });
}

function unavailableTranscription(): Promise<VideoTranscription> {
  return Promise.resolve({ succeeded: false, segments: [], evidence: [], warning: "audio transcription provider is unavailable in Foundation" });
}

function unavailableScreenText(): Promise<VideoScreenText> {
  return Promise.resolve({ succeeded: false, segments: [], evidence: [], warning: "screen OCR provider is unavailable in Foundation" });
}

function defaultMediaResolver(_resolution: VideoResolution, page: VideoPageExtraction): Promise<VideoMedia | null> {
  if (!page.candidateMediaUrl) return Promise.resolve(null);
  try {
    const url = assertSafeMediaUrl(page.candidateMediaUrl);
    return Promise.resolve({ url: url.toString(), evidence: { kind: "media", source: "douyin-page" } });
  } catch {
    return Promise.resolve(null);
  }
}

export function createDefaultVideoAdapters(): VideoUnderstandingAdapters {
  return {
    resolve: createHttpDouyinResolver(),
    extractPage: defaultPageExtractor,
    resolveMedia: defaultMediaResolver,
    transcribe: unavailableTranscription,
    extractScreenText: unavailableScreenText,
  };
}

function mergeTranscript(speech: VideoSpeechSegment[], screenText: VideoScreenTextSegment[]): string {
  const entries = [
    ...speech.map((segment) => ({ at: segment.startSeconds ?? Number.POSITIVE_INFINITY, text: segment.text })),
    ...screenText.map((segment) => ({ at: segment.timestampSeconds ?? Number.POSITIVE_INFINITY, text: segment.text })),
  ].filter((entry) => entry.text.trim()).sort((left, right) => left.at - right.at || left.text.localeCompare(right.text));
  const output: string[] = [];
  for (const entry of entries) if (output.at(-1) !== entry.text) output.push(entry.text);
  return output.join("\n");
}

export function createVideoUnderstandingService(adapters: VideoUnderstandingAdapters = createDefaultVideoAdapters()): VideoUnderstandingService {
  const MAX_CACHE_ENTRIES = 64;
  const cache = new Map<string, VideoUnderstandingResult>();
  return {
    async understand(input) {
      const request = parseVideoUnderstandingRequest(input);
      let resolution: VideoResolution;
      try {
        assertSafeDouyinUrl(request.url);
        resolution = await adapters.resolve(request.url);
      } catch (error) {
        if (error instanceof VideoPipelineError) throw error;
        throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "Douyin URL resolution failed", 502);
      }
      let canonicalUrl: URL;
      try {
        if (resolution.sourceUrl !== request.url) throw new Error("resolver source URL does not match request");
        canonicalUrl = assertSafeDouyinUrl(resolution.canonicalUrl);
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(resolution.videoId)) throw new Error("invalid video id");
        const canonicalVideoId = /^\/video\/([A-Za-z0-9_-]{1,128})\/?$/.exec(canonicalUrl.pathname)?.[1];
        if (canonicalVideoId !== undefined && canonicalVideoId !== resolution.videoId) throw new Error("video id does not match canonical URL");
      } catch {
        throw new VideoPipelineError("VIDEO_RESOLUTION_FAILED", "canonical Douyin resolution is invalid", 422);
      }
      const cacheKey = `${canonicalUrl.toString()}:foundation-v1`;
      const cached = cache.get(cacheKey);
      if (cached) return cached;
      const warnings: string[] = [];
      let page: VideoPageExtraction = { metadata: {}, pageText: false, evidence: [] };
      try {
        page = await adapters.extractPage(resolution);
      } catch {
        warnings.push("page extraction failed");
      }
      let media: VideoMedia | null = null;
      try {
        const candidateMedia = await adapters.resolveMedia(resolution, page);
        if (candidateMedia) {
          const mediaUrl = assertSafeMediaUrl(candidateMedia.url);
          await assertDnsSafeHost(mediaUrl.hostname);
          media = { ...candidateMedia, url: mediaUrl.toString() };
          if (adapters.fetchMedia) {
            const fetched = await adapters.fetchMedia(media.url);
            const fetchedUrl = assertSafeMediaUrl(fetched.finalUrl);
            await assertDnsSafeHost(fetchedUrl.hostname);
            if (!(fetched.bytes instanceof Uint8Array) || fetched.bytes.byteLength > VIDEO_MAX_RESPONSE_BYTES) {
              throw new Error("fetched media bytes are invalid");
            }
            if (typeof fetched.contentType !== "string" || !isSafeMediaContentType(fetched.contentType)) {
              throw new Error("fetched media content type is invalid");
            }
            const fetchedDigest = createHash("sha256").update(fetched.bytes).digest("hex");
            if (!/^[0-9a-f]{64}$/.test(fetched.sha256) || fetched.sha256 !== fetchedDigest) {
              throw new Error("fetched media digest is invalid");
            }
            media = {
              ...media,
              url: fetchedUrl.toString(),
              bytes: fetched.bytes,
              contentType: fetched.contentType.trim().toLowerCase().split(";", 1)[0],
              sha256: fetchedDigest,
            };
          }
        }
      } catch {
        media = null;
        warnings.push("media resolution failed");
      }
      let transcription: VideoTranscription = { succeeded: false, segments: [], evidence: [], warning: "audio transcription unavailable" };
      try {
        transcription = await adapters.transcribe(media);
      } catch {
        warnings.push("audio transcription failed");
      }
      let screen: VideoScreenText = { succeeded: false, segments: [], evidence: [], warning: "screen OCR unavailable" };
      try {
        screen = await adapters.extractScreenText(media);
      } catch {
        warnings.push("screen OCR failed");
      }
      if (transcription.warning) warnings.push(transcription.warning);
      if (screen.warning) warnings.push(screen.warning);
      const speech = transcription.segments;
      const screenText = screen.segments;
      const result = parseVideoUnderstandingResult({
        contractVersion: VIDEO_UNDERSTANDING_CONTRACT_VERSION,
        source: "douyin",
        sourceUrl: request.url,
        canonicalUrl: canonicalUrl.toString(),
        videoId: resolution.videoId,
        metadata: page.metadata,
        speech,
        screenText,
        mergedTranscript: mergeTranscript(speech, screenText),
        coverage: computeVideoCoverage({
          linkResolved: true,
          pageText: page.pageText,
          mediaResolved: media !== null,
          audioTranscript: transcription.succeeded,
          screenOcr: screen.succeeded,
        }),
        evidence: [...page.evidence, ...(media ? [media.evidence] : []), ...transcription.evidence, ...screen.evidence, { kind: "merge", source: "deterministic-merger" }],
        warnings,
      });
      cache.set(cacheKey, result);
      // Keep the foundation cache bounded.  Each result is contract-bounded,
      // but an unbounded URL cardinality would still permit memory growth from
      // valid requests.
      while (cache.size > MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return result;
    },
  };
}

export function hashVideoSource(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
