const encoder = new TextEncoder();

function lengthPrefixed(value: string): string {
  const bytes = encoder.encode(value);
  return `${bytes.byteLength}:${value}`;
}

export function canonicalContractBytes(
  domain: string,
  fields: readonly (readonly [string, string])[],
): Uint8Array {
  return canonicalBytesWithHeader(`PLANLOOP_${domain}_V1.1`, fields);
}

/** Canonical length-prefixed fields with an explicit protocol domain header. */
export function canonicalBytesWithHeader(
  header: string,
  fields: readonly (readonly [string, string])[],
): Uint8Array {
  const body = fields
    .map(([name, value]) => `${lengthPrefixed(name)}${lengthPrefixed(value)}`)
    .join("");
  return encoder.encode(`${header}\n${body}`);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
