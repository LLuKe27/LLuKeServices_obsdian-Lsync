import { describe, expect, it } from "vitest";
import { StateStore } from "../../src/sync/state-store";
import type { SyncState, VaultFileMeta, VaultPort } from "../../src/types";

function createMemoryVault(
  configDir = ".obsidian",
  initialTextFiles: Record<string, string> = {},
): { vault: VaultPort; textFiles: Map<string, string> } {
  const textFiles = new Map<string, string>(Object.entries(initialTextFiles));

  const vault: VaultPort = {
    getConfigDir: () => configDir,
    listVaultFiles: (): VaultFileMeta[] => [],
    listConfigFiles: async (): Promise<VaultFileMeta[]> => [],
    readBinary: async (): Promise<ArrayBuffer> => new ArrayBuffer(0),
    writeBinary: async (): Promise<void> => {},
    deleteFile: async (path: string): Promise<void> => {
      textFiles.delete(path);
    },
    exists: async (path: string): Promise<boolean> => textFiles.has(path),
    readText: async (path: string): Promise<string> => {
      const value = textFiles.get(path);
      if (value === undefined) {
        throw new Error(`Missing file: ${path}`);
      }
      return value;
    },
    writeText: async (path: string, content: string): Promise<void> => {
      textFiles.set(path, content);
    },
  };

  return { vault, textFiles };
}

describe("StateStore", () => {
  it("resolves normalized state and corrupt backup paths from configDir", () => {
    const { vault: defaultVault } = createMemoryVault(".obsidian");
    const defaultStore = new StateStore(defaultVault);
    expect(defaultStore.getStatePath()).toBe(".obsidian/plugins/manual-github-vault-sync/sync-state.json");
    expect(defaultStore.getCorruptBackupPath()).toBe(
      ".obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json",
    );

    const { vault: customVault } = createMemoryVault(" /.obsidian-custom/ ");
    const customStore = new StateStore(customVault);
    expect(customStore.getStatePath()).toBe(".obsidian-custom/plugins/manual-github-vault-sync/sync-state.json");
    expect(customStore.getCorruptBackupPath()).toBe(
      ".obsidian-custom/plugins/manual-github-vault-sync/sync-state.corrupt.json",
    );
  });

  it("returns fresh empty state with recoveredFromCorrupt=false when state file is missing", async () => {
    const { vault } = createMemoryVault();
    const store = new StateStore(vault);

    const first = await store.load();
    expect(first).toEqual({
      state: {
        lastSyncedCommitSha: null,
        lastSyncTimestamp: null,
        files: {},
      },
      recoveredFromCorrupt: false,
    });

    first.state.files["injected.md"] = {
      sha256: "abc",
      gitBlobSha: "def",
      mtime: 1,
      size: 2,
    };
    const fresh = store.createEmptyState();
    expect(fresh.files).toEqual({});
  });

  it("saves formatted JSON and round-trips valid SyncState through load()", async () => {
    const { vault, textFiles } = createMemoryVault();
    const store = new StateStore(vault);

    const state: SyncState = {
      lastSyncedCommitSha: "0123456789abcdef0123456789abcdef01234567",
      lastSyncTimestamp: "2026-12-07T18:00:00.000Z",
      files: {
        "Notas/Dia.md": {
          sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
          gitBlobSha: "ce013625030ba8dba906f756967f9e9ca394464a",
          mtime: 1733594400000,
          size: 42,
        },
      },
    };

    await store.save(state);

    const rawSaved = textFiles.get(store.getStatePath());
    expect(rawSaved).toBe(JSON.stringify(state, null, 2));

    const loaded = await store.load();
    expect(loaded).toEqual({
      state,
      recoveredFromCorrupt: false,
    });
  });

  it("backs up malformed JSON to sync-state.corrupt.json without deleting user files", async () => {
    const corruptRaw = "{ invalid json ::: ";
    const statePath = ".obsidian/plugins/manual-github-vault-sync/sync-state.json";
    const { vault, textFiles } = createMemoryVault(".obsidian", {
      [statePath]: corruptRaw,
      "Notas/Importante.md": "keep me safe",
    });
    const store = new StateStore(vault);

    const result = await store.load();

    expect(result).toEqual({
      state: {
        lastSyncedCommitSha: null,
        lastSyncTimestamp: null,
        files: {},
      },
      recoveredFromCorrupt: true,
    });
    expect(textFiles.get(store.getCorruptBackupPath())).toBe(corruptRaw);
    expect(textFiles.get("Notas/Importante.md")).toBe("keep me safe");
  });

  it("backs up valid JSON with invalid schema to sync-state.corrupt.json", async () => {
    const statePath = ".obsidian/plugins/manual-github-vault-sync/sync-state.json";
    const invalidPayloads = [
      "null",
      "[]",
      JSON.stringify({ lastSyncedCommitSha: 123, lastSyncTimestamp: null, files: {} }),
      JSON.stringify({ lastSyncedCommitSha: null, lastSyncTimestamp: 999, files: {} }),
      JSON.stringify({ lastSyncedCommitSha: null, lastSyncTimestamp: null, files: [] }),
      JSON.stringify({
        lastSyncedCommitSha: null,
        lastSyncTimestamp: null,
        files: {
          "bad.md": { sha256: "aaa", gitBlobSha: "bbb", mtime: "100", size: 5 },
        },
      }),
      JSON.stringify({
        lastSyncedCommitSha: null,
        lastSyncTimestamp: null,
        files: {
          "bad-size.md": { sha256: "aaa", gitBlobSha: "bbb", mtime: 100, size: null },
        },
      }),
    ];

    for (const raw of invalidPayloads) {
      const { vault, textFiles } = createMemoryVault(".obsidian", {
        [statePath]: raw,
      });
      const store = new StateStore(vault);

      const result = await store.load();
      expect(result.recoveredFromCorrupt).toBe(true);
      expect(result.state).toEqual({
        lastSyncedCommitSha: null,
        lastSyncTimestamp: null,
        files: {},
      });
      expect(textFiles.get(store.getCorruptBackupPath())).toBe(raw);
    }
  });
});
