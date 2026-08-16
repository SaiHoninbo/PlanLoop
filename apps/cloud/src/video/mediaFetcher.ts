import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders, RequestOptions } from "node:http";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  assertSafeMediaUrl,
  resolveSafeHost,
  VIDEO_MAX_REDIRECTS,
  VIDEO_MAX_RESPONSE_BYTES,
  VIDEO_REQUEST_TIMEOUT_MS,
} from "./urlSafety.js";

export interface MediaResolvedAddress {
  address: string;
  family: number;
}

export interface MediaResponse {
  statusCode: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Uint8Array>;
}

export type MediaRequest = (
  target: URL,
  resolvedAddress: MediaResolvedAddress,
  timeoutMs: number,
) => Promise<MediaResponse>;

export interface MediaEgressPolicy {
  authorize(target: URL): Promise<void> | void;
}

export interface BoundedMedia {
  finalUrl: string;
  contentType: string;
  bytes: Uint8Array;
  sha256: string;
}

export interface MediaFetchOptions {
  egressPolicy: MediaEgressPolicy;
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  resolver?: typeof dnsLookup;
  request?: MediaRequest;
  allowedContentTypes?: readonly string[];
}

export class MediaFetchError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "MediaFetchError";
  }
}

type ClosableBody = AsyncIterable<Uint8Array> & {
  destroy?: (error?: Error) => void;
  return?: () => Promise<unknown> | unknown;
};

async function closeBody(body: AsyncIterable<Uint8Array>): Promise<void> {
  const closable = body as ClosableBody;
  try {
    if (typeof closable.destroy === "function") {
      closable.destroy();
      return;
    }
    if (typeof closable.return === "function") await closable.return();
  } catch {
    // Cleanup is best effort; the original bounded error is authoritative.
  }
}

async function withDeadline<T>(promise: Promise<T>, timeoutMs: number, code: string, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new MediaFetchError(code, message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function headerValue(headers: IncomingHttpHeaders | Record<string, string | undefined>, name: string): string | undefined {
  const normalizedName = name.toLowerCase();
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === normalizedName);
  const value = entry?.[1];
  if (Array.isArray(value)) return value[0];
  return value;
}

function normalizeHeaders(headers: IncomingHttpHeaders): Record<string, string | undefined> {
  const normalized: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(headers)) normalized[key.toLowerCase()] = Array.isArray(value) ? value[0] : value;
  return normalized;
}

function nativeMediaRequest(target: URL, resolvedAddress: MediaResolvedAddress, timeoutMs: number): Promise<MediaResponse> {
  return new Promise((resolve, reject) => {
    const transport = target.protocol === "https:" ? httpsRequest : httpRequest;
    const options: RequestOptions = {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: {
        accept: "video/*,audio/*,application/octet-stream;q=0.8",
        "user-agent": "PlanLoop-VideoLiveProvider/1.0",
      },
      timeout: timeoutMs,
      lookup(hostname, _options, callback) {
        if (hostname.toLowerCase() !== target.hostname.toLowerCase()) {
          callback(new Error("unexpected DNS hostname"), "", 0);
          return;
        }
        callback(null, resolvedAddress.address, resolvedAddress.family);
      },
    };
    const request = transport(options, (response) => {
      resolve({ statusCode: response.statusCode ?? 0, headers: normalizeHeaders(response.headers), body: response });
    });
    request.on("timeout", () => request.destroy(new Error("media request timed out")));
    request.on("error", reject);
    request.end();
  });
}

async function readBounded(body: AsyncIterable<Uint8Array>, maxBytes: number, timeoutMs: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const deadline = Date.now() + timeoutMs;
  const iterator = body[Symbol.asyncIterator]();
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new MediaFetchError("MEDIA_RESPONSE_TIMEOUT", "media response timed out");
      const result = await withDeadline(iterator.next(), remaining, "MEDIA_RESPONSE_TIMEOUT", "media response timed out");
      if (result.done) break;
      const chunk = result.value;
      total += chunk.byteLength;
      if (total > maxBytes) throw new MediaFetchError("MEDIA_RESPONSE_TOO_LARGE", "media response exceeds the maximum size");
      chunks.push(chunk);
    }
  } catch (error) {
    await closeBody(body);
    if (error instanceof MediaFetchError) throw error;
    throw new MediaFetchError("MEDIA_RESPONSE_READ_FAILED", "media response could not be read");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function contentTypeAllowed(contentType: string, allowedContentTypes: readonly string[]): boolean {
  return allowedContentTypes.some((allowed) => {
    const normalized = allowed.trim().toLowerCase();
    return normalized.endsWith("/") ? contentType.startsWith(normalized) : contentType === normalized;
  });
}

function contentTypePolicySafe(allowedContentType: string): boolean {
  const normalized = allowedContentType.trim().toLowerCase();
  return normalized === "application/octet-stream"
    || normalized === "application/vnd.apple.mpegurl"
    || normalized === "application/dash+xml"
    || normalized === "video/"
    || normalized === "audio/"
    || /^(?:video|audio)\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(normalized);
}

export function isSafeMediaContentType(value: string): boolean {
  const contentType = value.trim().toLowerCase().split(";", 1)[0];
  return contentType.startsWith("video/")
    || contentType.startsWith("audio/")
    || contentType === "application/octet-stream"
    || contentType === "application/vnd.apple.mpegurl"
    || contentType === "application/dash+xml";
}

export async function fetchBoundedMedia(value: string, options: MediaFetchOptions): Promise<BoundedMedia> {
  const maxBytes = options.maxBytes ?? VIDEO_MAX_RESPONSE_BYTES;
  const maxRedirects = options.maxRedirects ?? VIDEO_MAX_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? VIDEO_REQUEST_TIMEOUT_MS;
  const allowedContentTypes = options.allowedContentTypes ?? ["video/", "audio/", "application/octet-stream"];
  if (!options.egressPolicy) throw new MediaFetchError("MEDIA_EGRESS_POLICY_REQUIRED", "media egress policy is required");
  if (allowedContentTypes.some((contentType) => !contentTypePolicySafe(contentType))) throw new MediaFetchError("MEDIA_CONTENT_TYPE_POLICY_INVALID", "media content type policy is invalid");
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > VIDEO_MAX_RESPONSE_BYTES) throw new MediaFetchError("MEDIA_LIMIT_INVALID", "media byte limit is invalid");
  if (!Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > VIDEO_MAX_REDIRECTS) throw new MediaFetchError("MEDIA_LIMIT_INVALID", "media redirect limit is invalid");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > VIDEO_REQUEST_TIMEOUT_MS) throw new MediaFetchError("MEDIA_LIMIT_INVALID", "media timeout is invalid");

  let current: URL;
  try {
    current = assertSafeMediaUrl(value);
  } catch {
    throw new MediaFetchError("MEDIA_URL_INVALID", "media URL is invalid or unsafe");
  }
  const resolver = options.resolver ?? dnsLookup;
  const request = options.request ?? nativeMediaRequest;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    try {
      await withDeadline(Promise.resolve(options.egressPolicy.authorize(current)), timeoutMs, "MEDIA_EGRESS_TIMEOUT", "media egress authorization timed out");
    } catch (error) {
      if (error instanceof MediaFetchError) throw error;
      throw new MediaFetchError("MEDIA_EGRESS_DENIED", "media egress authorization denied the request");
    }
    let resolvedAddress: MediaResolvedAddress;
    try {
      resolvedAddress = await withDeadline(resolveSafeHost(current.hostname, resolver), timeoutMs, "MEDIA_DNS_TIMEOUT", "media host resolution timed out");
    } catch (error) {
      if (error instanceof MediaFetchError) throw error;
      throw new MediaFetchError("MEDIA_DNS_UNSAFE", "media host resolution is unsafe");
    }
    let response: MediaResponse;
    try {
      response = await withDeadline(request(current, resolvedAddress, timeoutMs), timeoutMs, "MEDIA_REQUEST_TIMEOUT", "media request timed out");
    } catch (error) {
      if (error instanceof MediaFetchError) throw error;
      throw new MediaFetchError("MEDIA_REQUEST_FAILED", "media request failed");
    }
    if (response.statusCode >= 300 && response.statusCode < 400) {
      const location = headerValue(response.headers, "location");
      if (!location) {
        await closeBody(response.body);
        throw new MediaFetchError("MEDIA_REDIRECT_INVALID", "media redirect location is missing");
      }
      if (hop === maxRedirects) {
        await closeBody(response.body);
        throw new MediaFetchError("MEDIA_REDIRECT_LIMIT", "media redirect limit exceeded");
      }
      try {
        current = assertSafeMediaUrl(new URL(location, current).toString());
      } catch {
        await closeBody(response.body);
        throw new MediaFetchError("MEDIA_REDIRECT_INVALID", "media redirect target is unsafe");
      }
      await closeBody(response.body);
      continue;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      await closeBody(response.body);
      throw new MediaFetchError("MEDIA_RESPONSE_INVALID", "media provider returned an unsupported response");
    }
    const contentLength = headerValue(response.headers, "content-length");
    if (contentLength !== undefined && (!/^\d+$/.test(contentLength) || Number(contentLength) > maxBytes)) {
      await closeBody(response.body);
      throw new MediaFetchError("MEDIA_RESPONSE_TOO_LARGE", "media response exceeds the maximum size");
    }
    const rawContentType = headerValue(response.headers, "content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!rawContentType || !contentTypeAllowed(rawContentType, allowedContentTypes)) {
      await closeBody(response.body);
      throw new MediaFetchError("MEDIA_CONTENT_TYPE_INVALID", "media content type is not allowed");
    }
    const bytes = await readBounded(response.body, maxBytes, timeoutMs);
    return {
      finalUrl: current.toString(),
      contentType: rawContentType,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }
  throw new MediaFetchError("MEDIA_REDIRECT_LIMIT", "media redirect limit exceeded");
}
