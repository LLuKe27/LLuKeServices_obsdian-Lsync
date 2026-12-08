import { describe, expect, it } from "vitest";
import { encodeUtf8, sha256Hex } from "../../src/sync/hash";
import { scanVaultFiles } from "../../src/sync/vault-scanner";
import type { SyncState, VaultFileMeta, VaultPort } from "../../src/types";

interface FakeVaultInput {
  configDir?: string;
  vaultFiles: Array<{ path: string; mtime: number; size: number; bytes: Uint8Array }>;
  configFiles?: Array<{ path: string; mtime: number; size: number; bytes: Uint8Array }>;
}

function createFakeVault(input: FakeVaultInput): {
  vault: VaultPort;
  readBinaryCalls: string[];
} {
  const readBinaryCalls: string[] = [];
  const binaryMap = new Map<string, Uint8Array>();

  const toMeta = (entries: FakeVaultInput["vaultFiles"]): VaultFileMeta[] =>
    entries.map((entry) => {
      binaryMap.set(entry.path, entry.bytes);
      return { path: entry.path, mtime: entry.mtime, size: entry.size };
    });

  const vaultMetas = toMeta(input.vaultFiles);
  const configMetas = toMeta(input.configFiles ?? []);

  const vault: VaultPort = {
    getConfigDir: () => input.configDir ?? ".obsidian",
    listVaultFiles: () => vaultMetas,
    listConfigFiles: async () => configMetas,
    readBinary: async (path: string): Promise<ArrayBuffer> => {
      readBinaryCalls.push(path);
      const bytes = binaryMap.get(path);
      if (!bytes) {
        throw new Error(`Unexpected readBinary for missing path: ${path}`);
      }
      return new Uint8Array(bytes).buffer;
    },
    writeBinary: async () => {},
    deleteFile: async () => {},
    exists: async (path: string) => binaryMap.has(path),
    readText: async () => "",
    writeText: async () => {},
  };

  return { vault, readBinaryCalls };
}

describe("scanVaultFiles", () => {
  it("blocks hardcoded secret and git paths even when includeConfigDir=true and excludePatterns=[]", async () => {
    const configDir = ".obsidian-mobile";
    const { vault, readBinaryCalls } = createFakeVault({
      configDir,
      vaultFiles: [
        { path: "Notas/Publica.md", mtime: 100, size: 3, bytes: encodeUtf8("abc") },
        { path: ".git", mtime: 100, size: 1, bytes: encodeUtf8("x") },
        { path: ".git/config", mtime: 100, size: 10, bytes: encodeUtf8("[core]\n") },
      ],
      configFiles: [
        {
          path: `${configDir}/plugins/manual-github-vault-sync/data.json`,
          mtime: 100,
          size: 20,
          bytes: encodeUtf8('{"githubToken":"ghp_secret"}'),
        },
        {
          path: `${configDir}/plugins/manual-github-vault-sync/sync-state.json`,
          mtime: 100,
          size: 2,
          bytes: encodeUtf8("{}"),
        },
        {
          path: `${configDir}/plugins/manual-github-vault-sync/sync-state.corrupt.json`,
          mtime: 100,
          size: 2,
          bytes: encodeUtf8("{}"),
        },
        {
          path: `${configDir}/app.json`,
          mtime: 100,
          size: 2,
          bytes: encodeUtf8("{}"),
        },
      ],
    });

    const result = await scanVaultFiles(vault, {
      includeConfigDir: true,
      excludePatterns: [],
    });

    expect(Array.from(result.files.keys())).toEqual([`${configDir}/app.json`, "Notas/Publica.md"]);
    expect(result.skippedUnsafe).toEqual([]);
    expect(readBinaryCalls).not.toContain(`${configDir}/plugins/manual-github-vault-sync/data.json`);
    expect(readBinaryCalls).not.toContain(".git/config");
    expect(result.files.get("Notas/Publica.md")?.sha256).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("excludes configDir when includeConfigDir=false and deduplicates overlapping files when true", async () => {
    const sharedBytes = encodeUtf8('{"vimMode":true}');
    const { vault, readBinaryCalls } = createFakeVault({
      vaultFiles: [
        { path: "Note.md", mtime: 10, size: 5, bytes: encodeUtf8("hello") },
        { path: ".obsidian/app.json", mtime: 20, size: sharedBytes.byteLength, bytes: sharedBytes },
      ],
      configFiles: [
        { path: ".obsidian/app.json", mtime: 20, size: sharedBytes.byteLength, bytes: sharedBytes },
        { path: ".obsidian/workspace.json", mtime: 25, size: 2, bytes: encodeUtf8("{}") },
      ],
    });

    const withoutConfig = await scanVaultFiles(vault, {
      includeConfigDir: false,
      excludePatterns: [".obsidian/workspace.json"],
    });
    expect(Array.from(withoutConfig.files.keys())).toEqual(["Note.md"]);

    readBinaryCalls.length = 0;
    const withConfig = await scanVaultFiles(vault, {
      includeConfigDir: true,
      excludePatterns: [".obsidian/workspace.json"],
    });
    expect(Array.from(withConfig.files.keys())).toEqual([".obsidian/app.json", "Note.md"]);
    expect(readBinaryCalls.filter((p) => p === ".obsidian/app.json")).toHaveLength(1);
  });

  it("drops excluded files before path-safety checks and skips unsafe paths without hashing them", async () => {
    const { vault, readBinaryCalls } = createFakeVault({
      vaultFiles: [
        { path: "Valid.md", mtime: 10, size: 3, bytes: encodeUtf8("abc") },
        { path: "bad:name.md", mtime: 10, size: 3, bytes: encodeUtf8("bad") },
        { path: "Case.md", mtime: 10, size: 1, bytes: encodeUtf8("1") },
        { path: "case.md", mtime: 10, size: 1, bytes: encodeUtf8("2") },
        { path: "Cafe\u0301.md", mtime: 10, size: 1, bytes: encodeUtf8("3") },
        { path: ".trash/ignored:bad.md", mtime: 10, size: 1, bytes: encodeUtf8("4") },
        { path: "ignore/Dup.md", mtime: 10, size: 1, bytes: encodeUtf8("5") },
        { path: "ignore/dup.md", mtime: 10, size: 1, bytes: encodeUtf8("6") },
      ],
    });

    const result = await scanVaultFiles(vault, {
      includeConfigDir: false,
      excludePatterns: [".trash/*", "ignore/Dup.md"],
    });

    expect(Array.from(result.files.keys())).toEqual(["Valid.md", "ignore/dup.md"]);
    expect(readBinaryCalls).toEqual(["Valid.md", "ignore/dup.md"]);
    expect(result.skippedUnsafe).toEqual([
      { path: "Case.md", kind: "case-collision", detail: "collides with case.md" },
      { path: "case.md", kind: "case-collision", detail: "collides with Case.md" },
      { path: "bad:name.md", kind: "windows-invalid", detail: 'illegal character in "bad:name.md"' },
      { path: "Cafe\u0301.md", kind: "non-nfc", detail: "filename is not NFC-normalised" },
    ]);
  });

  it("reuses cached sha256 when mtime and size match, and recomputes when either changes", async () => {
    const unchangedBytes = encodeUtf8("cached-content");
    const mtimeChangedBytes = encodeUtf8("updated-1");
    const sizeChangedBytes = encodeUtf8("updated-longer");

    const { vault, readBinaryCalls } = createFakeVault({
      vaultFiles: [
        { path: "cached.md", mtime: 1000, size: unchangedBytes.byteLength, bytes: unchangedBytes },
        { path: "mtime-changed.md", mtime: 2001, size: mtimeChangedBytes.byteLength, bytes: mtimeChangedBytes },
        { path: "size-changed.md", mtime: 3000, size: sizeChangedBytes.byteLength, bytes: sizeChangedBytes },
        { path: "brand-new.md", mtime: 4000, size: 3, bytes: encodeUtf8("abc") },
      ],
    });

    const previousState: SyncState = {
      lastSyncedCommitSha: "commit-1",
      lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
      files: {
        "cached.md": {
          sha256: "cached-sha256-value",
          gitBlobSha: "blob-1",
          mtime: 1000,
          size: unchangedBytes.byteLength,
        },
        "mtime-changed.md": {
          sha256: "stale-sha-mtime",
          gitBlobSha: "blob-2",
          mtime: 2000,
          size: mtimeChangedBytes.byteLength,
        },
        "size-changed.md": {
          sha256: "stale-sha-size",
          gitBlobSha: "blob-3",
          mtime: 3000,
          size: sizeChangedBytes.byteLength - 4,
        },
      },
    };

    const result = await scanVaultFiles(vault, {
      includeConfigDir: false,
      excludePatterns: [],
      previousState,
    });

    expect(readBinaryCalls).not.toContain("cached.md");
    expect(readBinaryCalls).toEqual(["brand-new.md", "mtime-changed.md", "size-changed.md"]);

    expect(result.files.get("cached.md")).toEqual({
      path: "cached.md",
      sha256: "cached-sha256-value",
      mtime: 1000,
      size: unchangedBytes.byteLength,
    });
    expect(result.files.get("mtime-changed.md")?.sha256).toBe(await sha256Hex(mtimeChangedBytes));
    expect(result.files.get("size-changed.md")?.sha256).toBe(await sha256Hex(sizeChangedBytes));
    expect(result.files.get("brand-new.md")?.sha256).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("blocks case-variant hardcoded paths (.OBSIDIAN/.../data.json and .GIT/config) even when includeConfigDir=true", async () => {
    const { vault, readBinaryCalls } = createFakeVault({
      configDir: ".obsidian",
      vaultFiles: [
        { path: "Notas/Ok.md", mtime: 100, size: 2, bytes: encodeUtf8("ok") },
        { path: ".GIT/config", mtime: 100, size: 6, bytes: encodeUtf8("[core]") },
      ],
      configFiles: [
        {
          path: ".OBSIDIAN/plugins/manual-github-vault-sync/data.json",
          mtime: 100,
          size: 10,
          bytes: encodeUtf8('{"a":1}'),
        },
        {
          path: ".obsidian/app.json",
          mtime: 100,
          size: 2,
          bytes: encodeUtf8("{}"),
        },
      ],
    });

    const result = await scanVaultFiles(vault, {
      includeConfigDir: true,
      excludePatterns: [],
    });

    expect(Array.from(result.files.keys())).toEqual([".obsidian/app.json", "Notas/Ok.md"]);
    expect(result.skippedUnsafe).toEqual([]);
    expect(readBinaryCalls).not.toContain(".OBSIDIAN/plugins/manual-github-vault-sync/data.json");
    expect(readBinaryCalls).not.toContain(".GIT/config");
  });
});
