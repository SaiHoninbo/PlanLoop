import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export const VIDEO_MAX_URL_BYTES = 2_048;
export const VIDEO_MAX_REDIRECTS = 5;
export const VIDEO_MAX_RESPONSE_BYTES = 1_048_576;
export const VIDEO_REQUEST_TIMEOUT_MS = 5_000;

const DOuyinHosts = new Set(["v.douyin.com", "douyin.com", "www.douyin.com"]);
const PRIVATE_HOSTNAMES = new Set(["localhost", "localhost.localdomain", "metadata.google.internal"]);

function isPrivateIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return true;
  const [a, b] = octets;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168))
    || (a === 198 && b >= 18 && b <= 19) || a >= 224;
}

function isPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const rawParts = normalized.split("::");
  if (rawParts.length > 2) return true;
  const expand = (part: string): number[] | null => {
    if (!part) return [];
    const values: number[] = [];
    for (const piece of part.split(":")) {
      if (piece.includes(".")) {
        const octets = piece.split(".").map(Number);
        if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
        values.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
        values.push(Number.parseInt(piece, 16));
      }
    }
    return values;
  };
  const left = expand(rawParts[0]);
  const right = expand(rawParts[1] ?? "");
  if (!left || !right) return true;
  const missing = 8 - left.length - right.length;
  if (rawParts.length === 1) {
    if (left.length !== 8) return true;
  } else if (missing < 1) {
    return true;
  }
  const hextets = rawParts.length === 1 ? left : [...left, ...Array.from({ length: missing }, () => 0), ...right];
  if (hextets.length !== 8) return true;
  const first = hextets[0];
  const mapped = hextets.slice(0, 5).every((value) => value === 0) && hextets[5] === 0xffff;
  if (mapped) {
    const ipv4 = `${hextets[6] >> 8}.${hextets[6] & 0xff}.${hextets[7] >> 8}.${hextets[7] & 0xff}`;
    return isPrivateIpv4(ipv4);
  }
  return hextets.every((value) => value === 0)
    || (hextets.slice(0, 7).every((value) => value === 0) && hextets[7] === 1)
    || (first & 0xfe00) === 0xfc00
    || (first & 0xffc0) === 0xfe80
    || (first & 0xff00) === 0xff00
    || (hextets[0] === 0x2001 && hextets[1] === 0x0db8);
}

export function isPrivateOrReservedAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPrivateIpv4(address);
  if (version === 6) return isPrivateIpv6(address);
  return false;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function rejectUnsafeUrlShape(parsed: URL): void {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("unsupported URL protocol");
  if (parsed.username || parsed.password || parsed.hash) throw new Error("URL credentials and fragments are forbidden");
  if (byteLength(parsed.toString()) > VIDEO_MAX_URL_BYTES) throw new Error("URL exceeds the maximum length");
  if (/[\u0000-\u001f\u007f]/.test(parsed.toString())) throw new Error("URL contains control characters");
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (PRIVATE_HOSTNAMES.has(hostname) || isPrivateOrReservedAddress(hostname)) throw new Error("private or reserved network target");
}

export function assertSafeDouyinUrl(value: string): URL {
  if (typeof value !== "string" || byteLength(value.trim()) > VIDEO_MAX_URL_BYTES) throw new Error("URL is invalid or too large");
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("URL is invalid");
  }
  rejectUnsafeUrlShape(parsed);
  if (parsed.protocol !== "https:") throw new Error("Douyin URL must use HTTPS");
  const hostname = parsed.hostname.toLowerCase();
  if (!DOuyinHosts.has(hostname)) throw new Error("URL host is not an allowed Douyin host");
  if (hostname === "v.douyin.com") {
    if (!parsed.pathname || parsed.pathname === "/") throw new Error("Douyin short URL code is missing");
  } else if (!/^\/video\/[A-Za-z0-9_-]{1,128}\/?$/.test(parsed.pathname)) {
    throw new Error("Douyin canonical video path is invalid");
  }
  return parsed;
}

export function assertSafeMediaUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("media URL is invalid");
  }
  rejectUnsafeUrlShape(parsed);
  if (parsed.protocol !== "https:") throw new Error("media URL must use HTTPS");
  return parsed;
}

export async function resolveSafeHost(hostname: string, resolver: typeof lookup = lookup): Promise<{ address: string; family: number }> {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (PRIVATE_HOSTNAMES.has(normalized) || isPrivateOrReservedAddress(normalized)) throw new Error("private or reserved network target");
  const addresses = await resolver(normalized, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((entry) => isPrivateOrReservedAddress(entry.address))) {
    throw new Error("DNS resolved to an unsafe network target");
  }
  return addresses[0];
}

export async function assertDnsSafeHost(hostname: string, resolver: typeof lookup = lookup): Promise<void> {
  await resolveSafeHost(hostname, resolver);
}

export function assertSafeRedirect(base: URL, location: string): URL {
  let target: URL;
  try {
    target = new URL(location, base);
  } catch {
    throw new Error("redirect target is invalid");
  }
  return assertSafeDouyinUrl(target.toString());
}
