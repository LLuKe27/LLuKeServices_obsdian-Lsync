import type {
  DiffEntry,
  DiffKind,
  FileStateEntry,
  LocalFileSnapshot,
  LocalStatusSummary,
  SyncState,
} from "../types";
import type { UnsafePath } from "../util/path-safety";
import { gitBlobSha1 } from "./hash";

function compareLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function getStateEntry(state: SyncState, path: string): FileStateEntry | undefined {
  return Object.prototype.hasOwnProperty.call(state.files, path) ? state.files[path] : undefined;
}

/**
 * Computes a purely offline summary of local creations, modifications, deletions,
 * and unchanged files relative to the last synced `SyncState`.
 */
export function computeLocalStatus(
  localFiles: Map<string, LocalFileSnapshot>,
  state: SyncState,
  skippedUnsafe: UnsafePath[] = [],
): LocalStatusSummary {
  const created: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  let unchangedCount = 0;

  for (const [path, local] of localFiles.entries()) {
    const stateEntry = getStateEntry(state, path);
    if (!stateEntry) {
      created.push(path);
    } else if (local.sha256 !== stateEntry.sha256) {
      modified.push(path);
    } else {
      unchangedCount++;
    }
  }

  for (const path of Object.keys(state.files)) {
    if (!localFiles.has(path)) {
      deleted.push(path);
    }
  }

  created.sort(compareLex);
  modified.sort(compareLex);
  deleted.sort(compareLex);

  return {
    created,
    modified,
    deleted,
    unchangedCount,
    skippedUnsafe: [...skippedUnsafe],
  };
}

async function classifyDiffKind(
  path: string,
  local: LocalFileSnapshot | undefined,
  stateEntry: FileStateEntry | undefined,
  remoteBlobSha: string | undefined,
  readLocalBytes?: (path: string) => Promise<ArrayBuffer>,
): Promise<DiffKind> {
  if (!stateEntry) {
    if (local && remoteBlobSha === undefined) {
      return "local-created";
    }
    if (!local && remoteBlobSha !== undefined) {
      return "remote-created";
    }
    if (local && remoteBlobSha !== undefined && readLocalBytes) {
      const localBlobSha = await gitBlobSha1(await readLocalBytes(path));
      return localBlobSha === remoteBlobSha ? "unchanged" : "conflict";
    }
    return "conflict";
  }

  const localChanged = !local || local.sha256 !== stateEntry.sha256;
  const remoteChanged = remoteBlobSha === undefined || remoteBlobSha !== stateEntry.gitBlobSha;

  if (!localChanged && !remoteChanged) {
    return "unchanged";
  }
  if (localChanged && !remoteChanged) {
    return local ? "local-modified" : "local-deleted";
  }
  if (!localChanged && remoteChanged) {
    return remoteBlobSha !== undefined ? "remote-modified" : "remote-deleted";
  }

  // Both local and remote diverged from the recorded baseline.
  if (!local && remoteBlobSha === undefined) {
    return "unchanged";
  }
  if (local && remoteBlobSha !== undefined && readLocalBytes) {
    const localBlobSha = await gitBlobSha1(await readLocalBytes(path));
    if (localBlobSha === remoteBlobSha) {
      return "unchanged";
    }
  }
  return "conflict";
}

/**
 * Performs a deterministic, lexicographically sorted three-way diff across local files,
 * persisted `SyncState`, and remote Git tree blob SHAs.
 */
export async function computeThreeWayDiff(
  localFiles: Map<string, LocalFileSnapshot>,
  state: SyncState,
  remoteFiles: Map<string, string>,
  readLocalBytes?: (path: string) => Promise<ArrayBuffer>,
): Promise<DiffEntry[]> {
  const allPaths = new Set<string>([
    ...localFiles.keys(),
    ...Object.keys(state.files),
    ...remoteFiles.keys(),
  ]);
  const sortedPaths = Array.from(allPaths).sort(compareLex);
  const entries: DiffEntry[] = [];

  for (const path of sortedPaths) {
    const local = localFiles.get(path);
    const stateEntry = getStateEntry(state, path);
    const remoteBlobSha = remoteFiles.get(path);
    const kind = await classifyDiffKind(path, local, stateEntry, remoteBlobSha, readLocalBytes);

    const entry: DiffEntry = { path, kind };
    if (local !== undefined) {
      entry.local = local;
    }
    if (stateEntry !== undefined) {
      entry.state = stateEntry;
    }
    if (remoteBlobSha !== undefined) {
      entry.remoteBlobSha = remoteBlobSha;
    }
    entries.push(entry);
  }

  return entries;
}
