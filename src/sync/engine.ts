import { MAX_BLOB_CONCURRENCY } from "../constants";
import { GitHubApiError } from "../github/api";
import type {
  ConflictResolutionChoice,
  ConflictResolverPort,
  DiffEntry,
  FileStateEntry,
  GitHubConfig,
  GitHubPort,
  GitHubTreeEntry,
  LocalFileSnapshot,
  LocalStatusSummary,
  PlatformPort,
  PullResult,
  PushResult,
  SyncState,
  SyncStatus,
  VaultFileMeta,
  VaultPort,
} from "../types";
import { findUnsafePaths, type UnsafePath } from "../util/path-safety";
import {
  buildEffectiveExcludePatterns,
  isPathExcluded,
  sanitizeMessageWithToken,
} from "../util/security";
import { buildConflictRemotePath } from "./conflict-path";
import { computeLocalStatus, computeThreeWayDiff } from "./diff";
import { arrayBufferToBase64, decodeUtf8, isLikelyTextFile, sha256Hex } from "./hash";
import { StateStore } from "./state-store";
import { scanVaultFiles } from "./vault-scanner";

export const FAST_FORWARD_BLOCKED_MESSAGE =
  "Push bloqueado: existem alterações mais recentes no GitHub que ainda não foram baixadas. Execute o comando PULL antes de enviar.";

export interface SyncEngineOptions {
  includeConfigDir: boolean;
  excludePatterns: string[];
  onStatusChange?: (status: SyncStatus, detail?: string) => void;
}

export interface SyncEngineDependencies {
  vault: VaultPort;
  github: GitHubPort;
  conflicts: ConflictResolverPort;
  platform: PlatformPort;
}

interface UploadedBlobRecord {
  path: string;
  sha256: string;
  blobSha: string;
  mtime: number;
  size: number;
}

interface WrittenRemoteRecord {
  path: string;
  remoteBlobSha: string;
  bytes: ArrayBuffer;
}

interface ResolvedConflictInputs {
  binaryConflicts: Set<string>;
  textChoices: Map<string, ConflictResolutionChoice>;
}

function validateConfig(config: GitHubConfig): GitHubConfig {
  const repoOwner = config.repoOwner.trim();
  const repoName = config.repoName.trim();
  const branch = config.branch.trim();
  const githubToken = config.githubToken.trim();

  const missing: string[] = [];
  if (!repoOwner) missing.push("GitHub Owner");
  if (!repoName) missing.push("Repository Name");
  if (!branch) missing.push("Branch");
  if (!githubToken) missing.push("Fine-grained PAT");

  if (missing.length > 0) {
    throw new Error(
      `Configuração incompleta: preencha ${missing.join(", ")} antes de sincronizar.`,
    );
  }

  return { repoOwner, repoName, branch, githubToken };
}

function validateConfigOrEmitError(
  config: GitHubConfig,
  onStatusChange?: (status: SyncStatus, detail?: string) => void,
): GitHubConfig {
  try {
    return validateConfig(config);
  } catch (err) {
    const sanitized = sanitizeSyncError(err, config.githubToken);
    onStatusChange?.("error", sanitized.message);
    throw sanitized;
  }
}

function sanitizeSyncError(err: unknown, rawToken: string): Error {
  if (err instanceof GitHubApiError) {
    const sanitized = sanitizeMessageWithToken(err.message, rawToken);
    return sanitized === err.message ? err : new GitHubApiError(sanitized, err.status, err.code);
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  const sanitized = sanitizeMessageWithToken(rawMessage, rawToken);
  if (err instanceof Error && sanitized === rawMessage) {
    return err;
  }
  return new Error(sanitized);
}

function setFileEntry(
  target: Record<string, FileStateEntry>,
  path: string,
  entry: FileStateEntry,
): void {
  Object.defineProperty(target, path, {
    value: entry,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneFilesRecord(source: Record<string, FileStateEntry>): Record<string, FileStateEntry> {
  const copy: Record<string, FileStateEntry> = {};
  for (const [path, entry] of Object.entries(source)) {
    setFileEntry(copy, path, { ...entry });
  }
  return copy;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatCommitMessage(platform: PlatformPort, now: Date): string {
  const target = platform.isMobile ? "mobile" : "desktop";
  const year = now.getUTCFullYear();
  const month = pad2(now.getUTCMonth() + 1);
  const day = pad2(now.getUTCDate());
  const hours = pad2(now.getUTCHours());
  const minutes = pad2(now.getUTCMinutes());
  return `vault sync [${target}]: ${year}-${month}-${day} ${hours}:${minutes}`;
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let aborted = false;

  async function runWorker(): Promise<void> {
    while (!aborted) {
      const current = nextIndex;
      if (current >= items.length) {
        return;
      }
      nextIndex++;
      try {
        results[current] = await worker(items[current]);
      } catch (err) {
        aborted = true;
        throw err;
      }
    }
  }

  const workers: Promise<void>[] = [];
  for (let i = 0; i < limit; i++) {
    workers.push(runWorker());
  }
  await Promise.all(workers);
  return results;
}

function filterRemoteTree(
  remoteFiles: Map<string, string>,
  configDir: string,
  effectivePatterns: string[],
): { filteredRemoteFiles: Map<string, string>; remoteUnsafe: UnsafePath[] } {
  const eligiblePaths: string[] = [];
  for (const path of remoteFiles.keys()) {
    if (!isPathExcluded(path, configDir, effectivePatterns)) {
      eligiblePaths.push(path);
    }
  }

  const remoteUnsafe = findUnsafePaths(eligiblePaths);
  const unsafeSet = new Set(remoteUnsafe.map((item) => item.path));

  const filteredRemoteFiles = new Map<string, string>();
  for (const path of eligiblePaths) {
    if (!unsafeSet.has(path)) {
      const blobSha = remoteFiles.get(path);
      if (blobSha !== undefined) {
        filteredRemoteFiles.set(path, blobSha);
      }
    }
  }

  return { filteredRemoteFiles, remoteUnsafe };
}

function detectCrossSideCaseCollisions(
  diffEntries: DiffEntry[],
  localFiles: Map<string, LocalFileSnapshot>,
  unsafePathSet: Set<string>,
): UnsafePath[] {
  const remoteDeletedPaths = new Set<string>();
  for (const entry of diffEntries) {
    if (entry.kind === "remote-deleted" && !unsafePathSet.has(entry.path)) {
      remoteDeletedPaths.add(entry.path);
    }
  }

  const survivingLocalByLower = new Map<string, Set<string>>();
  for (const localPath of localFiles.keys()) {
    if (remoteDeletedPaths.has(localPath)) {
      continue;
    }
    const lower = localPath.toLowerCase();
    let group = survivingLocalByLower.get(lower);
    if (!group) {
      group = new Set<string>();
      survivingLocalByLower.set(lower, group);
    }
    group.add(localPath);
  }

  const crossSideUnsafe: UnsafePath[] = [];
  for (const entry of diffEntries) {
    if (
      entry.kind !== "remote-created" &&
      entry.kind !== "remote-modified" &&
      !(entry.kind === "conflict" && entry.remoteBlobSha !== undefined)
    ) {
      continue;
    }
    const localMatches = survivingLocalByLower.get(entry.path.toLowerCase());
    if (!localMatches) {
      continue;
    }
    const colliding = Array.from(localMatches).filter((p) => p !== entry.path);
    if (colliding.length > 0) {
      unsafePathSet.add(entry.path);
      crossSideUnsafe.push({
        path: entry.path,
        kind: "case-collision",
        detail: `collides with ${colliding.join(", ")}`,
      });
    }
  }

  return crossSideUnsafe;
}

function mergeUnsafePaths(primary: UnsafePath[], secondary: UnsafePath[]): UnsafePath[] {
  const seen = new Set<string>();
  const merged: UnsafePath[] = [];
  for (const item of [...primary, ...secondary]) {
    const key = `${item.kind}\0${item.path}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

async function readVaultMetaMap(
  vault: VaultPort,
  includeConfigDir: boolean,
): Promise<Map<string, VaultFileMeta>> {
  const metas = new Map<string, VaultFileMeta>();
  for (const meta of vault.listVaultFiles()) {
    metas.set(meta.path, meta);
  }
  if (includeConfigDir) {
    for (const meta of await vault.listConfigFiles()) {
      if (!metas.has(meta.path)) {
        metas.set(meta.path, meta);
      }
    }
  }
  return metas;
}

/**
 * Manual, deterministic GitHub sync engine supporting offline local status,
 * three-way Pull with conflict resolution, and Fast-Forward guarded atomic Push.
 */
export class SyncEngine {
  private readonly vault: VaultPort;
  private readonly github: GitHubPort;
  private readonly conflicts: ConflictResolverPort;
  private readonly platform: PlatformPort;
  private readonly stateStore: StateStore;

  constructor(deps: SyncEngineDependencies) {
    this.vault = deps.vault;
    this.github = deps.github;
    this.conflicts = deps.conflicts;
    this.platform = deps.platform;
    this.stateStore = new StateStore(deps.vault);
  }

  async getLocalStatus(opts: {
    includeConfigDir: boolean;
    excludePatterns: string[];
  }): Promise<LocalStatusSummary> {
    const { state } = await this.stateStore.load();
    const { status } = await this.scanLocalWithStatus(state, opts);
    return status;
  }

  private async scanLocalWithStatus(
    state: SyncState,
    opts: { includeConfigDir: boolean; excludePatterns: string[] },
  ): Promise<{
    configDir: string;
    effectivePatterns: string[];
    localFiles: Map<string, LocalFileSnapshot>;
    status: LocalStatusSummary;
    unsafePathSet: Set<string>;
  }> {
    const configDir = this.vault.getConfigDir();
    const effectivePatterns = buildEffectiveExcludePatterns(
      configDir,
      opts.includeConfigDir,
      opts.excludePatterns,
    );
    const { files: localFiles, skippedUnsafe } = await scanVaultFiles(this.vault, {
      includeConfigDir: opts.includeConfigDir,
      excludePatterns: opts.excludePatterns,
      previousState: state,
    });
    const status = computeLocalStatus(localFiles, state, skippedUnsafe);
    const unsafePathSet = new Set(skippedUnsafe.map((item) => item.path));
    status.deleted = status.deleted.filter(
      (path) => !isPathExcluded(path, configDir, effectivePatterns) && !unsafePathSet.has(path),
    );
    return { configDir, effectivePatterns, localFiles, status, unsafePathSet };
  }

  async pull(config: GitHubConfig, opts: SyncEngineOptions): Promise<PullResult> {
    const validConfig = validateConfigOrEmitError(config, opts.onStatusChange);

    opts.onStatusChange?.("pulling");

    try {
      const { state, recoveredFromCorrupt } = await this.stateStore.load();
      const warnings: string[] = [];
      if (recoveredFromCorrupt) {
        warnings.push(
          "O arquivo sync-state.json estava corrompido; um backup foi salvo em sync-state.corrupt.json e o estado foi reinicializado.",
        );
      }

      const head = await this.github.getBranchHead(validConfig, validConfig.branch);
      if (!head) {
        opts.onStatusChange?.("idle");
        return {
          status: "empty-repo",
          commitSha: null,
          downloaded: 0,
          deleted: 0,
          conflictsResolved: 0,
          conflictCopiesCreated: 0,
          skippedUnsafe: [],
          warnings,
        };
      }

      if (head.commitSha === state.lastSyncedCommitSha) {
        opts.onStatusChange?.("idle");
        return {
          status: "up-to-date",
          commitSha: head.commitSha,
          downloaded: 0,
          deleted: 0,
          conflictsResolved: 0,
          conflictCopiesCreated: 0,
          skippedUnsafe: [],
          warnings,
        };
      }

      const commit = await this.github.getCommit(validConfig, head.commitSha);
      const tree = await this.github.getTreeRecursive(validConfig, commit.treeSha);
      if (tree.truncated) {
        throw new Error(
          "A árvore remota retornada pelo GitHub está truncada (repositório muito grande); Pull abortado para evitar remoções incorretas.",
        );
      }

      const configDir = this.vault.getConfigDir();
      const effectivePatterns = buildEffectiveExcludePatterns(
        configDir,
        opts.includeConfigDir,
        opts.excludePatterns,
      );
      const { filteredRemoteFiles, remoteUnsafe } = filterRemoteTree(
        tree.files,
        configDir,
        effectivePatterns,
      );
      const localScan = await scanVaultFiles(this.vault, {
        includeConfigDir: opts.includeConfigDir,
        excludePatterns: opts.excludePatterns,
        previousState: state,
      });
      const skippedUnsafe = mergeUnsafePaths(remoteUnsafe, localScan.skippedUnsafe);
      const unsafePathSet = new Set(skippedUnsafe.map((item) => item.path));

      const diffEntries = await computeThreeWayDiff(
        localScan.files,
        state,
        filteredRemoteFiles,
        (path) => this.vault.readBinary(path),
      );
      const crossSideUnsafe = detectCrossSideCaseCollisions(
        diffEntries,
        localScan.files,
        unsafePathSet,
      );
      const finalSkippedUnsafe = mergeUnsafePaths(skippedUnsafe, crossSideUnsafe);

      // Download all required blobs into memory before touching local files or sync-state.json.
      const downloadedBlobs = await this.downloadRequiredBlobs(
        validConfig,
        diffEntries,
        unsafePathSet,
      );
      const conflictResolution = await this.prepareConflictDecisions(
        diffEntries,
        downloadedBlobs,
        unsafePathSet,
        opts.onStatusChange,
      );

      const applied = await this.applyPullChanges(
        diffEntries,
        downloadedBlobs,
        conflictResolution,
        state.files,
        unsafePathSet,
        opts.includeConfigDir,
        warnings,
      );

      const now = this.platform.now?.() ?? new Date();
      await this.stateStore.save({
        lastSyncedCommitSha: head.commitSha,
        lastSyncTimestamp: now.toISOString(),
        files: applied.nextFiles,
      });

      opts.onStatusChange?.("idle");
      return {
        status: "pulled",
        commitSha: head.commitSha,
        downloaded: applied.downloaded,
        deleted: applied.deleted,
        conflictsResolved: applied.conflictsResolved,
        conflictCopiesCreated: applied.conflictCopiesCreated,
        skippedUnsafe: finalSkippedUnsafe,
        warnings,
      };
    } catch (err) {
      const sanitized = sanitizeSyncError(err, validConfig.githubToken);
      opts.onStatusChange?.("error", sanitized.message);
      throw sanitized;
    }
  }

  async push(config: GitHubConfig, opts: SyncEngineOptions): Promise<PushResult> {
    const validConfig = validateConfigOrEmitError(config, opts.onStatusChange);

    opts.onStatusChange?.("pushing");

    try {
      const { state } = await this.stateStore.load();
      const head = await this.github.getBranchHead(validConfig, validConfig.branch);

      if (head !== null && head.commitSha !== state.lastSyncedCommitSha) {
        throw new Error(FAST_FORWARD_BLOCKED_MESSAGE);
      }
      if (head === null && state.lastSyncedCommitSha !== null) {
        throw new Error(
          `Branch remota "${validConfig.branch}" não encontrada no GitHub, mas o estado local já aponta para o commit ${state.lastSyncedCommitSha.slice(0, 7)}.`,
        );
      }

      const { configDir, effectivePatterns, localFiles, status, unsafePathSet } =
        await this.scanLocalWithStatus(state, opts);
      const { skippedUnsafe, deleted } = status;

      if (
        status.created.length === 0 &&
        status.modified.length === 0 &&
        deleted.length === 0
      ) {
        opts.onStatusChange?.("idle");
        return {
          status: "no-changes",
          commitSha: head?.commitSha ?? null,
          uploaded: 0,
          deleted: 0,
          bootstrappedEmptyRepo: false,
          skippedUnsafe,
        };
      }

      const now = this.platform.now?.() ?? new Date();
      const commitMessage = formatCommitMessage(this.platform, now);
      const toUpload = [...status.created, ...status.modified];

      let finalCommitSha: string;
      let uploadedRecords: UploadedBlobRecord[];
      let bootstrappedEmptyRepo = false;

      if (head === null) {
        bootstrappedEmptyRepo = true;
        const bootstrapResult = await this.pushEmptyRepoBootstrap(
          validConfig,
          toUpload,
          localFiles,
          commitMessage,
        );
        finalCommitSha = bootstrapResult.commitSha;
        uploadedRecords = bootstrapResult.uploadedRecords;
      } else {
        const standardResult = await this.pushStandardAtomic(
          validConfig,
          head.commitSha,
          toUpload,
          deleted,
          localFiles,
          commitMessage,
        );
        finalCommitSha = standardResult.commitSha;
        uploadedRecords = standardResult.uploadedRecords;
      }

      const nextFiles = cloneFilesRecord(state.files);
      for (const existingPath of Object.keys(nextFiles)) {
        if (
          isPathExcluded(existingPath, configDir, effectivePatterns) &&
          !unsafePathSet.has(existingPath)
        ) {
          delete nextFiles[existingPath];
        }
      }
      for (const deletedPath of deleted) {
        delete nextFiles[deletedPath];
      }
      for (const record of uploadedRecords) {
        setFileEntry(nextFiles, record.path, {
          sha256: record.sha256,
          gitBlobSha: record.blobSha,
          mtime: record.mtime,
          size: record.size,
        });
      }

      await this.stateStore.save({
        lastSyncedCommitSha: finalCommitSha,
        lastSyncTimestamp: now.toISOString(),
        files: nextFiles,
      });

      opts.onStatusChange?.("idle");
      return {
        status: "pushed",
        commitSha: finalCommitSha,
        uploaded: uploadedRecords.length,
        deleted: deleted.length,
        bootstrappedEmptyRepo,
        skippedUnsafe,
      };
    } catch (err) {
      const sanitized = sanitizeSyncError(err, validConfig.githubToken);
      opts.onStatusChange?.("error", sanitized.message);
      throw sanitized;
    }
  }

  private async downloadRequiredBlobs(
    config: GitHubConfig,
    diffEntries: DiffEntry[],
    unsafePathSet: ReadonlySet<string>,
  ): Promise<Map<string, ArrayBuffer>> {
    const targets: Array<{ path: string; blobSha: string }> = [];
    for (const entry of diffEntries) {
      if (unsafePathSet.has(entry.path)) {
        continue;
      }
      if (
        entry.remoteBlobSha !== undefined &&
        (entry.kind === "remote-created" ||
          entry.kind === "remote-modified" ||
          entry.kind === "conflict")
      ) {
        targets.push({ path: entry.path, blobSha: entry.remoteBlobSha });
      }
    }

    const fetched = await runWithConcurrency(targets, MAX_BLOB_CONCURRENCY, async (target) => {
      const bytes = await this.github.getBlob(config, target.blobSha);
      return { path: target.path, bytes };
    });

    const blobMap = new Map<string, ArrayBuffer>();
    for (const item of fetched) {
      blobMap.set(item.path, item.bytes);
    }
    return blobMap;
  }

  private async prepareConflictDecisions(
    diffEntries: DiffEntry[],
    downloadedBlobs: Map<string, ArrayBuffer>,
    unsafePathSet: ReadonlySet<string>,
    onStatusChange?: (status: SyncStatus, detail?: string) => void,
  ): Promise<ResolvedConflictInputs> {
    const binaryConflicts = new Set<string>();
    const textChoices = new Map<string, ConflictResolutionChoice>();

    for (const entry of diffEntries) {
      if (entry.kind !== "conflict" || entry.remoteBlobSha === undefined || unsafePathSet.has(entry.path)) {
        continue;
      }

      const remoteBytes = downloadedBlobs.get(entry.path);
      if (!remoteBytes) {
        throw new Error(`Conteúdo remoto ausente para conflito em "${entry.path}".`);
      }

      const remoteU8 = new Uint8Array(remoteBytes);
      const localBytes = entry.local ? await this.vault.readBinary(entry.path) : null;
      const localU8 = localBytes ? new Uint8Array(localBytes) : null;

      if (!isLikelyTextFile(entry.path, remoteU8) || (localU8 && !isLikelyTextFile(entry.path, localU8))) {
        binaryConflicts.add(entry.path);
        continue;
      }

      onStatusChange?.("conflict", entry.path);
      const choice = await this.conflicts.resolveTextConflict({
        path: entry.path,
        localContent: localU8 ? decodeUtf8(localU8) : "",
        remoteContent: decodeUtf8(remoteU8),
      });
      textChoices.set(entry.path, choice);
    }

    return { binaryConflicts, textChoices };
  }

  private async applyPullChanges(
    diffEntries: DiffEntry[],
    downloadedBlobs: Map<string, ArrayBuffer>,
    conflictResolution: ResolvedConflictInputs,
    previousFiles: Record<string, FileStateEntry>,
    unsafePathSet: ReadonlySet<string>,
    includeConfigDir: boolean,
    warnings: string[],
  ): Promise<{
    nextFiles: Record<string, FileStateEntry>;
    downloaded: number;
    deleted: number;
    conflictsResolved: number;
    conflictCopiesCreated: number;
  }> {
    const nextFiles = cloneFilesRecord(previousFiles);
    const writtenRemoteRecords: WrittenRemoteRecord[] = [];
    const warnedUnsafePaths = new Set<string>();
    const pushUnsafeWarning = (path: string): void => {
      if (!warnedUnsafePaths.has(path)) {
        warnedUnsafePaths.add(path);
        warnings.push(`Arquivo "${path}" ignorado por segurança de caminho e mantido localmente.`);
      }
    };
    let downloaded = 0;
    let deleted = 0;
    let conflictsResolved = 0;
    let conflictCopiesCreated = 0;

    // Delete remote-deleted files BEFORE writing remote-created/modified files so case-only renames
    // (e.g. note.md -> Note.md) remove the old casing first on case-insensitive filesystems.
    for (const entry of diffEntries) {
      if (entry.kind !== "remote-deleted") {
        continue;
      }
      if (unsafePathSet.has(entry.path)) {
        pushUnsafeWarning(entry.path);
        continue;
      }
      const expectedSha = entry.state?.sha256;
      if (expectedSha && (await this.vault.exists(entry.path))) {
        const currentBytes = await this.vault.readBinary(entry.path);
        const currentSha = await sha256Hex(currentBytes);
        if (currentSha !== expectedSha) {
          delete nextFiles[entry.path];
          warnings.push(
            `Arquivo "${entry.path}" foi modificado localmente antes da exclusão remota; versão local mantida.`,
          );
          continue;
        }
        await this.vault.deleteFile(entry.path);
        deleted++;
      }
      delete nextFiles[entry.path];
    }

    for (const entry of diffEntries) {
      switch (entry.kind) {
        case "remote-deleted":
        case "local-created":
        case "local-modified":
        case "local-deleted":
          break;

        case "unchanged": {
          if (entry.local && entry.remoteBlobSha) {
            setFileEntry(nextFiles, entry.path, {
              sha256: entry.local.sha256,
              gitBlobSha: entry.remoteBlobSha,
              mtime: entry.local.mtime,
              size: entry.local.size,
            });
          } else if (!entry.local && !entry.remoteBlobSha && !unsafePathSet.has(entry.path)) {
            delete nextFiles[entry.path];
          }
          break;
        }

        case "remote-created":
        case "remote-modified": {
          if (unsafePathSet.has(entry.path)) {
            pushUnsafeWarning(entry.path);
            break;
          }
          const bytes = downloadedBlobs.get(entry.path);
          if (!bytes || entry.remoteBlobSha === undefined) {
            throw new Error(`Dados remotos ausentes para "${entry.path}".`);
          }
          await this.vault.writeBinary(entry.path, bytes);
          writtenRemoteRecords.push({
            path: entry.path,
            remoteBlobSha: entry.remoteBlobSha,
            bytes,
          });
          downloaded++;
          break;
        }

        case "conflict": {
          if (unsafePathSet.has(entry.path)) {
            pushUnsafeWarning(entry.path);
            break;
          }
          if (entry.remoteBlobSha === undefined) {
            delete nextFiles[entry.path];
            warnings.push(
              `Conflito em "${entry.path}": modificado localmente e removido no GitHub. Versão local mantida.`,
            );
            break;
          }

          const remoteBytes = downloadedBlobs.get(entry.path);
          if (!remoteBytes) {
            throw new Error(`Conteúdo remoto ausente para conflito em "${entry.path}".`);
          }

          if (conflictResolution.binaryConflicts.has(entry.path)) {
            await this.writeConflictRemoteCopy(entry.path, remoteBytes);
            conflictCopiesCreated++;
            conflictsResolved++;
            setFileEntry(nextFiles, entry.path, {
              sha256: await sha256Hex(remoteBytes),
              gitBlobSha: entry.remoteBlobSha,
              mtime: -1,
              size: -1,
            });
            break;
          }

          const choice = conflictResolution.textChoices.get(entry.path);
          if (choice === "use-remote") {
            await this.vault.writeBinary(entry.path, remoteBytes);
            writtenRemoteRecords.push({
              path: entry.path,
              remoteBlobSha: entry.remoteBlobSha,
              bytes: remoteBytes,
            });
          } else {
            if (choice === "save-both") {
              await this.writeConflictRemoteCopy(entry.path, remoteBytes);
              conflictCopiesCreated++;
            }
            setFileEntry(nextFiles, entry.path, {
              sha256: await sha256Hex(remoteBytes),
              gitBlobSha: entry.remoteBlobSha,
              mtime: -1,
              size: -1,
            });
          }
          conflictsResolved++;
          break;
        }
      }
    }

    if (writtenRemoteRecords.length > 0) {
      const updatedMetas = await readVaultMetaMap(this.vault, includeConfigDir);
      for (const record of writtenRemoteRecords) {
        const meta = updatedMetas.get(record.path);
        setFileEntry(nextFiles, record.path, {
          sha256: await sha256Hex(record.bytes),
          gitBlobSha: record.remoteBlobSha,
          mtime: meta?.mtime ?? Date.now(),
          size: meta?.size ?? record.bytes.byteLength,
        });
      }
    }

    return {
      nextFiles,
      downloaded,
      deleted,
      conflictsResolved,
      conflictCopiesCreated,
    };
  }

  private async writeConflictRemoteCopy(path: string, remoteBytes: ArrayBuffer): Promise<void> {
    const conflictPath = await buildConflictRemotePath(path, (p) => this.vault.exists(p));
    await this.vault.writeBinary(conflictPath, remoteBytes);
  }

  private async uploadLocalBlobs(
    config: GitHubConfig,
    paths: readonly string[],
    localFiles: Map<string, LocalFileSnapshot>,
  ): Promise<UploadedBlobRecord[]> {
    return runWithConcurrency(paths, MAX_BLOB_CONCURRENCY, async (path) => {
      const snapshot = localFiles.get(path);
      if (!snapshot) {
        throw new Error(`Snapshot local ausente para "${path}".`);
      }
      const bytes = await this.vault.readBinary(path);
      const sha256 = await sha256Hex(bytes);
      const blobSha = await this.github.createBlob(config, arrayBufferToBase64(bytes));
      return {
        path,
        sha256,
        blobSha,
        mtime: snapshot.mtime,
        size: snapshot.size,
      };
    });
  }

  private async updateBranchRefGuarded(
    config: GitHubConfig,
    commitSha: string,
  ): Promise<void> {
    try {
      await this.github.updateBranchRef(config, config.branch, commitSha);
    } catch (err) {
      if (err instanceof GitHubApiError && err.code === "non-fast-forward") {
        throw new Error(FAST_FORWARD_BLOCKED_MESSAGE);
      }
      throw err;
    }
  }

  private async commitAndPushTree(
    config: GitHubConfig,
    parentCommitSha: string,
    entries: GitHubTreeEntry[],
    commitMessage: string,
  ): Promise<string> {
    const baseCommit = await this.github.getCommit(config, parentCommitSha);
    const newTreeSha = await this.github.createTree(config, entries, baseCommit.treeSha);
    const newCommitSha = await this.github.createCommit(
      config,
      commitMessage,
      newTreeSha,
      [parentCommitSha],
    );
    await this.updateBranchRefGuarded(config, newCommitSha);
    return newCommitSha;
  }

  private async pushEmptyRepoBootstrap(
    config: GitHubConfig,
    toUpload: readonly string[],
    localFiles: Map<string, LocalFileSnapshot>,
    commitMessage: string,
  ): Promise<{ commitSha: string; uploadedRecords: UploadedBlobRecord[] }> {
    if (toUpload.length === 0) {
      throw new Error("Não há arquivos elegíveis para inicializar o repositório vazio.");
    }
    const firstPath = toUpload[0];
    const firstSnapshot = localFiles.get(firstPath);
    if (!firstSnapshot) {
      throw new Error(`Snapshot local ausente para "${firstPath}".`);
    }

    const firstBytes = await this.vault.readBinary(firstPath);
    const firstSha256 = await sha256Hex(firstBytes);
    const initial = await this.github.createInitialFileViaContentsApi(
      config,
      firstPath,
      arrayBufferToBase64(firstBytes),
      commitMessage,
    );

    const firstRecord: UploadedBlobRecord = {
      path: firstPath,
      sha256: firstSha256,
      blobSha: initial.blobSha,
      mtime: firstSnapshot.mtime,
      size: firstSnapshot.size,
    };

    const remainingPaths = toUpload.slice(1);
    if (remainingPaths.length === 0) {
      return {
        commitSha: initial.commitSha,
        uploadedRecords: [firstRecord],
      };
    }

    const remainingRecords = await this.uploadLocalBlobs(config, remainingPaths, localFiles);
    const entries: GitHubTreeEntry[] = remainingRecords.map((record) => ({
      path: record.path,
      sha: record.blobSha,
      mode: "100644",
      type: "blob",
    }));
    const finalCommitSha = await this.commitAndPushTree(
      config,
      initial.commitSha,
      entries,
      commitMessage,
    );

    return {
      commitSha: finalCommitSha,
      uploadedRecords: [firstRecord, ...remainingRecords],
    };
  }

  private async pushStandardAtomic(
    config: GitHubConfig,
    headCommitSha: string,
    toUpload: readonly string[],
    deletedPaths: readonly string[],
    localFiles: Map<string, LocalFileSnapshot>,
    commitMessage: string,
  ): Promise<{ commitSha: string; uploadedRecords: UploadedBlobRecord[] }> {
    const uploadedRecords = await this.uploadLocalBlobs(config, toUpload, localFiles);

    const entries: GitHubTreeEntry[] = [
      ...uploadedRecords.map((record) => ({
        path: record.path,
        sha: record.blobSha,
        mode: "100644" as const,
        type: "blob" as const,
      })),
      ...deletedPaths.map((path) => ({
        path,
        sha: null,
        mode: "100644" as const,
        type: "blob" as const,
      })),
    ];

    const newCommitSha = await this.commitAndPushTree(
      config,
      headCommitSha,
      entries,
      commitMessage,
    );

    return {
      commitSha: newCommitSha,
      uploadedRecords,
    };
  }
}
