const BASE64_CHUNK_SIZE = 8192;
const TEXT_PROBE_BYTES = 8192;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });

function toBufferSource(bytes: ArrayBuffer | Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes instanceof Uint8Array) {
    // Copy into a fresh ArrayBuffer so sliced views (byteOffset > 0) hash only their slice.
    return new Uint8Array(bytes);
  }
  return new Uint8Array(bytes);
}

async function digestHex(algorithm: "SHA-256" | "SHA-1", data: BufferSource): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(algorithm, data);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/** Encode a UTF-8 string into bytes. */
export function encodeUtf8(text: string): Uint8Array {
  return utf8Encoder.encode(text);
}

/** Decode UTF-8 bytes into a string. */
export function decodeUtf8(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}

/** Compute the lowercase SHA-256 hex digest of an ArrayBuffer or Uint8Array. */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  return digestHex("SHA-256", toBufferSource(bytes));
}

/** Compute the Git blob SHA-1 hex digest ("blob <byteLength>\\0" + content). */
export async function gitBlobSha1(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const view = toBufferSource(bytes);
  const header = encodeUtf8(`blob ${view.byteLength}\0`);
  const payload = new Uint8Array(header.byteLength + view.byteLength);
  payload.set(header, 0);
  payload.set(view, header.byteLength);
  return digestHex("SHA-1", payload);
}

/** Convert an ArrayBuffer to Base64 in 8192-byte chunks without stack-overflowing spread. */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) {
    return "";
  }
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(i, i + BASE64_CHUNK_SIZE);
    chunks.push(String.fromCharCode(...chunk));
  }
  return btoa(chunks.join(""));
}

/** Decode a Base64 string (stripping embedded whitespace/newlines) into an ArrayBuffer. */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const normalized = base64.replace(/\s+/g, "");
  if (normalized.length === 0) {
    return new ArrayBuffer(0);
  }
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/** Heuristic text check: no NUL byte in the first 8192 bytes and valid UTF-8. */
export function isLikelyTextFile(_path: string, bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, TEXT_PROBE_BYTES);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0x00) {
      return false;
    }
  }
  try {
    utf8FatalDecoder.decode(bytes);
    return true;
  } catch {
    return false;
  }
}
