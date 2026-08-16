import { lookup } from "node:dns/promises";
import { describe, expect, it } from "vitest";
import { fetchBoundedMedia, MediaFetchError, type MediaResponse } from "../src/video/mediaFetcher.js";

function body(...chunks: string[]): AsyncIterable<Uint8Array> {
  return (async function* () {
    for (const chunk of chunks) yield new TextEncoder().encode(chunk);
  })();
}

function safeResolver(address = "203.0.113.20") {
  return (async () => [{ address, family: 4 }]) as unknown as typeof lookup;
}

describe("bounded live media fetch", () => {
  it("requires an explicit egress policy and pins the resolved address", async () => {
    const requests: Array<{ url: string; address: string; family: number }> = [];
    const result = await fetchBoundedMedia("https://cdn.example/video.mp4", {
      egressPolicy: { authorize: (target) => expect(target.hostname).toBe("cdn.example") },
      resolver: safeResolver(),
      request: async (target, resolved) => {
        requests.push({ url: target.toString(), ...resolved });
        return { statusCode: 200, headers: { "content-type": "video/mp4", "content-length": "5" }, body: body("video") };
      },
    });
    expect(requests).toEqual([{ url: "https://cdn.example/video.mp4", address: "203.0.113.20", family: 4 }]);
    expect(result.contentType).toBe("video/mp4");
    expect(new TextDecoder().decode(result.bytes)).toBe("video");
    expect(result.sha256).toBe("0cab1c9617404faf2b24e221e189ca5945813e14d3f766345b09ca13bbe28ffc");
  });

  it("re-authorizes every HTTPS redirect and rejects unsafe redirects", async () => {
    const authorized: string[] = [];
    const responses: MediaResponse[] = [
      { statusCode: 302, headers: { Location: "https://cdn.example/final.mp4" }, body: body("") },
      { statusCode: 200, headers: { "content-type": "video/mp4" }, body: body("ok") },
    ];
    const result = await fetchBoundedMedia("https://cdn.example/start.mp4", {
      egressPolicy: { authorize: (target) => { authorized.push(target.toString()); } },
      resolver: safeResolver(),
      request: async () => responses.shift()!,
    });
    expect(authorized).toEqual(["https://cdn.example/start.mp4", "https://cdn.example/final.mp4"]);
    expect(result.finalUrl).toBe("https://cdn.example/final.mp4");
    await expect(fetchBoundedMedia("https://cdn.example/start.mp4", {
      egressPolicy: { authorize: () => undefined },
      resolver: safeResolver(),
      request: async () => ({ statusCode: 302, headers: { location: "http://127.0.0.1/private" }, body: body("") }),
    })).rejects.toMatchObject({ code: "MEDIA_REDIRECT_INVALID" });
  });

  it("fails closed on unsafe DNS, content type, declared size, and streamed size", async () => {
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {
      egressPolicy: { authorize: () => undefined },
      resolver: (async () => [{ address: "192.168.1.10", family: 4 }]) as unknown as typeof lookup,
      request: async () => ({ statusCode: 200, headers: { "content-type": "video/mp4" }, body: body("never") }),
    })).rejects.toThrow();
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {
      egressPolicy: { authorize: () => undefined },
      resolver: safeResolver(),
      request: async () => ({ statusCode: 200, headers: { "content-type": "text/html" }, body: body("html") }),
    })).rejects.toMatchObject({ code: "MEDIA_CONTENT_TYPE_INVALID" });
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {
      maxBytes: 4,
      egressPolicy: { authorize: () => undefined },
      resolver: safeResolver(),
      request: async () => ({ statusCode: 200, headers: { "content-type": "video/mp4", "content-length": "5" }, body: body("video") }),
    })).rejects.toMatchObject({ code: "MEDIA_RESPONSE_TOO_LARGE" });
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {
      maxBytes: 4,
      egressPolicy: { authorize: () => undefined },
      resolver: safeResolver(),
      request: async () => ({ statusCode: 200, headers: { "content-type": "video/mp4" }, body: body("vi", "deo") }),
    })).rejects.toMatchObject({ code: "MEDIA_RESPONSE_TOO_LARGE" });
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {
      allowedContentTypes: ["text/html"],
      egressPolicy: { authorize: () => undefined },
      resolver: safeResolver(),
      request: async () => ({ statusCode: 200, headers: { "content-type": "text/html" }, body: body("html") }),
    })).rejects.toMatchObject({ code: "MEDIA_CONTENT_TYPE_POLICY_INVALID" });
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {
      allowedContentTypes: ["VIDEO/MP4"],
      egressPolicy: { authorize: () => undefined },
      resolver: safeResolver(),
      request: async () => ({ statusCode: 200, headers: { "content-type": "video/mp4" }, body: body("video") }),
    })).resolves.toMatchObject({ contentType: "video/mp4" });
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {} as never)).rejects.toBeInstanceOf(MediaFetchError);
  });

  it("sanitizes policy errors and closes redirect bodies", async () => {
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {
      egressPolicy: { authorize: () => { throw new Error("secret policy detail"); } },
      resolver: safeResolver(),
      request: async () => ({ statusCode: 200, headers: { "content-type": "video/mp4" }, body: body("never") }),
    })).rejects.toMatchObject({ code: "MEDIA_EGRESS_DENIED", message: "media egress authorization denied the request" });

    let closed = false;
    const redirectBody = {
      [Symbol.asyncIterator]() { return this; },
      async next() { return { done: false, value: new Uint8Array() }; },
      async return() { closed = true; return { done: true, value: undefined }; },
    } as unknown as AsyncIterable<Uint8Array>;
    const responses: MediaResponse[] = [
      { statusCode: 302, headers: { location: "https://cdn.example/final.mp4" }, body: redirectBody },
      { statusCode: 200, headers: { "content-type": "video/mp4" }, body: body("ok") },
    ];
    await fetchBoundedMedia("https://cdn.example/start.mp4", {
      egressPolicy: { authorize: () => undefined },
      resolver: safeResolver(),
      request: async () => responses.shift()!,
    });
    expect(closed).toBe(true);
  });

  it("bounds a trickle body by the end-to-end read deadline", async () => {
    await expect(fetchBoundedMedia("https://cdn.example/video.mp4", {
      timeoutMs: 5,
      egressPolicy: { authorize: () => undefined },
      resolver: safeResolver(),
      request: async () => ({
        statusCode: 200,
        headers: { "content-type": "video/mp4" },
        body: (async function* () {
          await new Promise((resolve) => setTimeout(resolve, 25));
          yield new TextEncoder().encode("late");
        })(),
      }),
    })).rejects.toMatchObject({ code: "MEDIA_RESPONSE_TIMEOUT" });
  });
});
