import { describe, expect, it } from "vitest";
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  decodeUtf8,
  encodeUtf8,
  gitBlobSha1,
  isLikelyTextFile,
  sha256Hex,
} from "../../src/sync/hash";

describe("hash, base64, and text/binary utilities", () => {
  it("computes SHA-256 hex digest for known inputs and empty input", async () => {
    await expect(sha256Hex(encodeUtf8("abc"))).resolves.toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    await expect(sha256Hex(new Uint8Array(0))).resolves.toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    await expect(sha256Hex(new ArrayBuffer(0))).resolves.toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("computes Git blob SHA-1 for known inputs and empty input", async () => {
    await expect(gitBlobSha1(encodeUtf8("hello\n"))).resolves.toBe(
      "ce013625030ba8dba906f756967f9e9ca394464a",
    );
    await expect(gitBlobSha1(new Uint8Array(0))).resolves.toBe(
      "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
    );
    await expect(gitBlobSha1(new ArrayBuffer(0))).resolves.toBe(
      "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
    );
  });

  it("hashes only the active slice when given a sliced Uint8Array view", async () => {
    const backed = encodeUtf8("xxhello\nyy");
    const slice = backed.subarray(2, 8); // "hello\n"

    await expect(gitBlobSha1(slice)).resolves.toBe(
      "ce013625030ba8dba906f756967f9e9ca394464a",
    );

    const abcBacked = encodeUtf8("--abc--");
    const abcSlice = abcBacked.subarray(2, 5);
    await expect(sha256Hex(abcSlice)).resolves.toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("handles empty buffers for Base64 encoding and decoding", () => {
    expect(arrayBufferToBase64(new ArrayBuffer(0))).toBe("");
    const decoded = base64ToArrayBuffer("");
    expect(decoded.byteLength).toBe(0);
    expect(base64ToArrayBuffer(" \r\n\t ").byteLength).toBe(0);
  });

  it("round-trips a 256 KB (>200 KB) binary buffer through Base64 without stack overflow and strips GitHub newlines", () => {
    const size = 256 * 1024; // 262144 bytes
    const original = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      original[i] = (i * 31 + 17) & 0xff;
    }

    const encoded = arrayBufferToBase64(original.buffer);
    expect(encoded.length).toBeGreaterThan(0);
    expect(encoded).not.toContain("\n");

    // Simulate GitHub Blobs API wrapping Base64 lines at 60 chars with \r\n
    const wrapped = encoded.match(/.{1,60}/g)!.join("\r\n") + "\n";
    const roundTripped = new Uint8Array(base64ToArrayBuffer(wrapped));

    expect(roundTripped.byteLength).toBe(size);
    expect(roundTripped).toEqual(original);
  });

  it("detects text vs binary files accurately", () => {
    const portugueseNote = encodeUtf8("Café — Notas 2026\n");
    expect(isLikelyTextFile("Notas/Café.md", portugueseNote)).toBe(true);

    expect(isLikelyTextFile("empty.md", new Uint8Array(0))).toBe(true);

    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(isLikelyTextFile("image.png", pngHeader)).toBe(false);

    const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0x80]);
    expect(isLikelyTextFile("corrupt.md", invalidUtf8)).toBe(false);
  });

  it("round-trips UTF-8 text via encodeUtf8 and decodeUtf8", () => {
    const text = "Olá, cofre Obsidian! 🚀\nLinha 2 — Café & Açaí.";
    const encoded = encodeUtf8(text);
    expect(encoded).toBeInstanceOf(Uint8Array);
    expect(decodeUtf8(encoded)).toBe(text);
    expect(decodeUtf8(new Uint8Array(0))).toBe("");
  });
});
