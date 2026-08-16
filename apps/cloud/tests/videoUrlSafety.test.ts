import { lookup } from "node:dns/promises";
import { describe, expect, it } from "vitest";
import {
  assertDnsSafeHost,
  assertSafeDouyinUrl,
  assertSafeMediaUrl,
  assertSafeRedirect,
  isPrivateOrReservedAddress,
} from "../src/video/urlSafety.js";

describe("Video URL safety", () => {
  it("rejects loopback, private, link-local, metadata, and obfuscated IPs", () => {
    for (const address of ["0.0.0.0", "10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "::1", "fc00::1", "fe80::1", "224.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:127.0.0.1"]) {
      expect(isPrivateOrReservedAddress(address), address).toBe(true);
    }
    expect(isPrivateOrReservedAddress("2001:4860:4860:0:0:0:0:8888")).toBe(false);
    expect(() => assertSafeDouyinUrl("http://127.0.0.1/video/123")).toThrow();
    expect(() => assertSafeDouyinUrl("http://www.douyin.com/video/123")).toThrow();
    expect(() => assertSafeDouyinUrl("https://v.douyin.com/video/123#token")).toThrow();
    expect(() => assertSafeDouyinUrl("https://evil-douyin.com/video/123")).toThrow();
  });

  it("validates canonical paths, media URLs, and redirect targets", () => {
    const canonical = assertSafeDouyinUrl("https://www.douyin.com/video/123");
    expect(canonical.pathname).toBe("/video/123");
    expect(() => assertSafeDouyinUrl("https://www.douyin.com/not-video/123")).toThrow();
    expect(assertSafeMediaUrl("https://cdn.example/video.mp4").protocol).toBe("https:");
    expect(() => assertSafeMediaUrl("http://cdn.example/video.mp4")).toThrow();
    expect(() => assertSafeRedirect(canonical, "https://example.com/private")).toThrow();
    expect(assertSafeRedirect(canonical, "/video/456").pathname).toBe("/video/456");
  });

  it("fails closed when DNS resolves to a private address", async () => {
    const unsafeResolver = (async () => [{ address: "192.168.1.10", family: 4 }]) as unknown as typeof lookup;
    const safeResolver = (async () => [{ address: "203.0.113.20", family: 4 }]) as unknown as typeof lookup;
    await expect(assertDnsSafeHost("cdn.example", unsafeResolver)).rejects.toThrow();
    await expect(assertDnsSafeHost("cdn.example", safeResolver)).resolves.toBeUndefined();
  });
});
