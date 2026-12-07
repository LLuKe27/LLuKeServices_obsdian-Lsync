import { CORRUPT_STATE_FILE_NAME, PLUGIN_ID, STATE_FILE_NAME } from "../constants";
import type { FileStateEntry, SyncState, VaultPort } from "../types";

function normalizeConfigDir(configDir: string): string {
  const trimmed = configDir.trim().replace(/^\/+|\/+$/g, "");
  return trimmed || ".obsidian";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidFileEntry(value: unknown): value is FileStateEntry {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.sha256 === "string" &&
    typeof value.gitBlobSha === "string" &&
    typeof value.mtime === "number" &&
    Number.isFinite(value.mtime) &&
    typeof value.size === "number" &&
    Number.isFinite(value.size)
  );
}

function parseValidatedSyncState(raw: string): SyncState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isPlainRecord(parsed)) {
    return null;
  }

  const { lastSyncedCommitSha, lastSyncTimestamp, files } = parsed;
  if (lastSyncedCommitSha !== null && typeof lastSyncedCommitSha !== "string") {
    return null;
  }
  if (lastSyncTimestamp !== null && typeof lastSyncTimestamp !== "string") {
    return null;
  }
  if (!isPlainRecord(files)) {
    return null;
  }

  const normalizedFiles: Record<string, FileStateEntry> = {};
  for (const [path, entry] of Object.entries(files)) {
    if (!isValidFileEntry(entry)) {
      return null;
    }
    Object.defineProperty(normalizedFiles, path, {
      value: {
        sha256: entry.sha256,
        gitBlobSha: entry.gitBlobSha,
        mtime: entry.mtime,
        size: entry.size,
      },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return {
    lastSyncedCommitSha,
    lastSyncTimestamp,
    files: normalizedFiles,
  };
}

/**
 * Persists and validates `sync-state.json` inside the plugin directory via `VaultPort`,
 * backing up corrupt payloads instead of deleting vault files.
 */
export class StateStore {
  constructor(private readonly vault: VaultPort) {}

  getStatePath(): string {
    return `${normalizeConfigDir(this.vault.getConfigDir())}/plugins/${PLUGIN_ID}/${STATE_FILE_NAME}`;
  }

  getCorruptBackupPath(): string {
    return `${normalizeConfigDir(this.vault.getConfigDir())}/plugins/${PLUGIN_ID}/${CORRUPT_STATE_FILE_NAME}`;
  }

  createEmptyState(): SyncState {
    return {
      lastSyncedCommitSha: null,
      lastSyncTimestamp: null,
      files: {},
    };
  }

  async load(): Promise<{ state: SyncState; recoveredFromCorrupt: boolean }> {
    const statePath = this.getStatePath();
    if (!(await this.vault.exists(statePath))) {
      return { state: this.createEmptyState(), recoveredFromCorrupt: false };
    }

    const raw = await this.vault.readText(statePath);
    const validated = parseValidatedSyncState(raw);
    if (!validated) {
      await this.vault.writeText(this.getCorruptBackupPath(), raw);
      return { state: this.createEmptyState(), recoveredFromCorrupt: true };
    }

    return { state: validated, recoveredFromCorrupt: false };
  }

  async save(state: SyncState): Promise<void> {
    await this.vault.writeText(this.getStatePath(), JSON.stringify(state, null, 2));
  }
}
