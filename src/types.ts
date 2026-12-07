import { DEFAULT_BRANCH } from "./constants";
import type { UnsafePath } from "./util/path-safety";

export interface PluginSettings {
  repoOwner: string;
  repoName: string;
  branch: string;
  githubToken: string;
  includeConfigDir: boolean;
  excludePatterns: string[];
}

export const DEFAULT_SETTINGS: PluginSettings = {
  repoOwner: "",
  repoName: "",
  branch: DEFAULT_BRANCH,
  githubToken: "",
  includeConfigDir: false,
  excludePatterns: [".obsidian/workspace.json", ".trash/*"],
};

export interface FileStateEntry {
  sha256: string;
  gitBlobSha: string;
  mtime: number;
  size: number;
}

export interface SyncState {
  lastSyncedCommitSha: string | null;
  lastSyncTimestamp: string | null;
  files: Record<string, FileStateEntry>;
}

export interface LocalFileSnapshot {
  path: string;
  sha256: string;
  mtime: number;
  size: number;
}

export interface RemoteTreeResult {
  commitSha: string;
  treeSha: string;
  files: Map<string, string>;
  truncated: boolean;
}

export type DiffKind =
  | "unchanged"
  | "local-created"
  | "local-modified"
  | "local-deleted"
  | "remote-created"
  | "remote-modified"
  | "remote-deleted"
  | "conflict";

export interface DiffEntry {
  path: string;
  kind: DiffKind;
  local?: LocalFileSnapshot;
  state?: FileStateEntry;
  remoteBlobSha?: string;
}

export interface LocalStatusSummary {
  created: string[];
  modified: string[];
  deleted: string[];
  unchangedCount: number;
  skippedUnsafe: UnsafePath[];
}

export type ConflictResolutionChoice = "keep-local" | "use-remote" | "save-both";

export type SyncStatus = "idle" | "pulling" | "pushing" | "conflict" | "error" | "testing";

export interface ConnectionTestResult {
  ok: boolean;
  status: number;
  repoFullName: string;
  canPush: boolean;
  branchExists: boolean;
  isEmptyRepo: boolean;
  headCommitSha: string | null;
  message: string;
}

export interface PullResult {
  status: "up-to-date" | "empty-repo" | "pulled";
  commitSha: string | null;
  downloaded: number;
  deleted: number;
  conflictsResolved: number;
  conflictCopiesCreated: number;
  skippedUnsafe: UnsafePath[];
  warnings: string[];
}

export interface PushResult {
  status: "no-changes" | "pushed";
  commitSha: string | null;
  uploaded: number;
  deleted: number;
  bootstrappedEmptyRepo: boolean;
  skippedUnsafe: UnsafePath[];
}

export interface VaultFileMeta {
  path: string;
  mtime: number;
  size: number;
}

export interface VaultPort {
  getConfigDir(): string;
  listVaultFiles(): VaultFileMeta[];
  listConfigFiles(): Promise<VaultFileMeta[]>;
  readBinary(path: string): Promise<ArrayBuffer>;
  writeBinary(path: string, data: ArrayBuffer): Promise<void>;
  deleteFile(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
}

export interface GitHubConfig {
  repoOwner: string;
  repoName: string;
  branch: string;
  githubToken: string;
}

export interface GitHubTreeEntry {
  path: string;
  sha: string | null;
  mode?: "100644" | "100755";
  type?: "blob";
}

export interface GitHubPort {
  testConnection(settings: GitHubConfig): Promise<ConnectionTestResult>;
  getBranchHead(config: GitHubConfig, branch: string): Promise<{ commitSha: string } | null>;
  getCommit(config: GitHubConfig, commitSha: string): Promise<{ sha: string; treeSha: string }>;
  getTreeRecursive(
    config: GitHubConfig,
    treeSha: string
  ): Promise<{ files: Map<string, string>; truncated: boolean }>;
  getBlob(config: GitHubConfig, blobSha: string): Promise<ArrayBuffer>;
  createBlob(config: GitHubConfig, contentBase64: string): Promise<string>;
  createTree(
    config: GitHubConfig,
    entries: GitHubTreeEntry[],
    baseTreeSha?: string
  ): Promise<string>;
  createCommit(
    config: GitHubConfig,
    message: string,
    treeSha: string,
    parents: string[]
  ): Promise<string>;
  updateBranchRef(config: GitHubConfig, branch: string, commitSha: string): Promise<void>;
  createInitialFileViaContentsApi(
    config: GitHubConfig,
    path: string,
    contentBase64: string,
    message: string
  ): Promise<{ commitSha: string; blobSha: string }>;
}

export interface ConflictResolverPort {
  resolveTextConflict(input: {
    path: string;
    localContent: string;
    remoteContent: string;
  }): Promise<ConflictResolutionChoice>;
}

export interface PlatformPort {
  isMobile: boolean;
  now?: () => Date;
}
