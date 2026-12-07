import { GitHubApiError } from "../../src/github/api";
import { base64ToArrayBuffer, encodeUtf8, gitBlobSha1 } from "../../src/sync/hash";
import type {
  ConnectionTestResult,
  GitHubConfig,
  GitHubPort,
  GitHubTreeEntry,
} from "../../src/types";

interface StoredCommit {
  sha: string;
  treeSha: string;
  message: string;
  parents: string[];
}

function toUint8Array(data: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof data === "string") {
    return encodeUtf8(data);
  }
  if (data instanceof Uint8Array) {
    return new Uint8Array(data);
  }
  return new Uint8Array(data);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FakeGitHubOptions {
  truncatedTree?: boolean;
  blobDelayMs?: number;
  failUpdateBranchRef422?: boolean;
  canPush?: boolean;
}

/**
 * In-memory `GitHubPort` test double simulating commits, trees, blobs, branch refs,
 * configurable failures (truncated trees, failing `getBlob`, `422` push races), and
 * concurrency watermarks.
 */
export class FakeGitHub implements GitHubPort {
  private readonly blobs = new Map<string, Uint8Array>();
  private readonly trees = new Map<string, Map<string, string>>();
  private readonly commits = new Map<string, StoredCommit>();
  private readonly branches = new Map<string, string>();
  private seq = 0;

  private truncatedTree: boolean;
  private blobDelayMs: number;
  private failUpdateBranchRef422: boolean;
  private canPush: boolean;
  private getBlobFailureRule: ((blobSha: string, callIndex: number) => boolean) | null = null;

  private activeGetBlob = 0;
  private activeCreateBlob = 0;
  maxConcurrentGetBlob = 0;
  maxConcurrentCreateBlob = 0;

  readonly callCounts = {
    testConnection: 0,
    getBranchHead: 0,
    getCommit: 0,
    getTreeRecursive: 0,
    getBlob: 0,
    createBlob: 0,
    createTree: 0,
    createCommit: 0,
    updateBranchRef: 0,
    createInitialFileViaContentsApi: 0,
  };

  readonly initialContentsCalls: Array<{ path: string; message: string; branch: string }> = [];
  readonly createdTreeEntries: Array<{ baseTreeSha?: string; entries: GitHubTreeEntry[] }> = [];

  constructor(options: FakeGitHubOptions = {}) {
    this.truncatedTree = options.truncatedTree ?? false;
    this.blobDelayMs = options.blobDelayMs ?? 0;
    this.failUpdateBranchRef422 = options.failUpdateBranchRef422 ?? false;
    this.canPush = options.canPush ?? true;
  }

  totalCalls(): number {
    return Object.values(this.callCounts).reduce((sum, n) => sum + n, 0);
  }

  setTruncatedTree(truncated: boolean): void {
    this.truncatedTree = truncated;
  }

  setBlobDelayMs(ms: number): void {
    this.blobDelayMs = ms;
  }

  setFailUpdateBranchRef422(fail: boolean): void {
    this.failUpdateBranchRef422 = fail;
  }

  setFailGetBlob(rule: ((blobSha: string, callIndex: number) => boolean) | null): void {
    this.getBlobFailureRule = rule;
  }

  async seedCommit(
    branch: string,
    files: Record<string, string | Uint8Array | ArrayBuffer>,
    message = "seed commit",
  ): Promise<{ commitSha: string; treeSha: string; blobShas: Record<string, string> }> {
    const treeFiles = new Map<string, string>();
    const blobShas: Record<string, string> = {};

    for (const [path, content] of Object.entries(files)) {
      const bytes = toUint8Array(content);
      const blobSha = await gitBlobSha1(bytes);
      this.blobs.set(blobSha, bytes);
      treeFiles.set(path, blobSha);
      blobShas[path] = blobSha;
    }

    const treeSha = `tree-${++this.seq}`;
    this.trees.set(treeSha, treeFiles);

    const parent = this.branches.get(branch);
    const commitSha = `commit-${++this.seq}`;
    this.commits.set(commitSha, {
      sha: commitSha,
      treeSha,
      message,
      parents: parent ? [parent] : [],
    });
    this.branches.set(branch, commitSha);

    return { commitSha, treeSha, blobShas };
  }

  getHeadCommitSha(branch = "main"): string | null {
    return this.branches.get(branch) ?? null;
  }

  getCommitRecord(commitSha: string): StoredCommit | undefined {
    return this.commits.get(commitSha);
  }

  getHeadFiles(branch = "main"): Map<string, Uint8Array> {
    const headSha = this.branches.get(branch);
    if (!headSha) {
      return new Map();
    }
    const commit = this.commits.get(headSha);
    if (!commit) {
      return new Map();
    }
    const tree = this.trees.get(commit.treeSha);
    if (!tree) {
      return new Map();
    }
    const out = new Map<string, Uint8Array>();
    for (const [path, blobSha] of tree.entries()) {
      const bytes = this.blobs.get(blobSha);
      if (bytes) {
        out.set(path, new Uint8Array(bytes));
      }
    }
    return out;
  }

  async testConnection(settings: GitHubConfig): Promise<ConnectionTestResult> {
    this.callCounts.testConnection++;
    const head = this.branches.get(settings.branch) ?? null;
    const isEmptyRepo = this.commits.size === 0;
    return {
      ok: this.canPush,
      status: 200,
      repoFullName: `${settings.repoOwner}/${settings.repoName}`,
      canPush: this.canPush,
      branchExists: head !== null,
      isEmptyRepo,
      headCommitSha: head,
      message: "ok",
    };
  }

  async getBranchHead(_config: GitHubConfig, branch: string): Promise<{ commitSha: string } | null> {
    this.callCounts.getBranchHead++;
    const commitSha = this.branches.get(branch);
    return commitSha ? { commitSha } : null;
  }

  async getCommit(
    _config: GitHubConfig,
    commitSha: string,
  ): Promise<{ sha: string; treeSha: string }> {
    this.callCounts.getCommit++;
    const commit = this.commits.get(commitSha);
    if (!commit) {
      throw new GitHubApiError(`Commit not found: ${commitSha}`, 404, "not-found");
    }
    return { sha: commit.sha, treeSha: commit.treeSha };
  }

  async getTreeRecursive(
    _config: GitHubConfig,
    treeSha: string,
  ): Promise<{ files: Map<string, string>; truncated: boolean }> {
    this.callCounts.getTreeRecursive++;
    const tree = this.trees.get(treeSha);
    if (!tree) {
      throw new GitHubApiError(`Tree not found: ${treeSha}`, 404, "not-found");
    }
    return {
      files: new Map(tree),
      truncated: this.truncatedTree,
    };
  }

  async getBlob(_config: GitHubConfig, blobSha: string): Promise<ArrayBuffer> {
    this.callCounts.getBlob++;
    const callIndex = this.callCounts.getBlob;
    this.activeGetBlob++;
    if (this.activeGetBlob > this.maxConcurrentGetBlob) {
      this.maxConcurrentGetBlob = this.activeGetBlob;
    }

    try {
      if (this.blobDelayMs > 0) {
        await sleep(this.blobDelayMs);
      }
      if (this.getBlobFailureRule?.(blobSha, callIndex)) {
        throw new GitHubApiError(`Simulated blob fetch failure for ${blobSha}`, 500, "api-error");
      }
      const bytes = this.blobs.get(blobSha);
      if (!bytes) {
        throw new GitHubApiError(`Blob not found: ${blobSha}`, 404, "not-found");
      }
      return new Uint8Array(bytes).buffer;
    } finally {
      this.activeGetBlob--;
    }
  }

  async createBlob(_config: GitHubConfig, contentBase64: string): Promise<string> {
    this.callCounts.createBlob++;
    this.activeCreateBlob++;
    if (this.activeCreateBlob > this.maxConcurrentCreateBlob) {
      this.maxConcurrentCreateBlob = this.activeCreateBlob;
    }

    try {
      if (this.blobDelayMs > 0) {
        await sleep(this.blobDelayMs);
      }
      const buffer = base64ToArrayBuffer(contentBase64);
      const bytes = new Uint8Array(buffer);
      const blobSha = await gitBlobSha1(bytes);
      this.blobs.set(blobSha, bytes);
      return blobSha;
    } finally {
      this.activeCreateBlob--;
    }
  }

  async createTree(
    _config: GitHubConfig,
    entries: GitHubTreeEntry[],
    baseTreeSha?: string,
  ): Promise<string> {
    this.callCounts.createTree++;
    this.createdTreeEntries.push({
      baseTreeSha,
      entries: entries.map((e) => ({ ...e })),
    });

    const nextFiles = baseTreeSha ? new Map(this.trees.get(baseTreeSha) ?? []) : new Map<string, string>();
    for (const entry of entries) {
      if (entry.sha === null) {
        nextFiles.delete(entry.path);
      } else {
        nextFiles.set(entry.path, entry.sha);
      }
    }

    const treeSha = `tree-${++this.seq}`;
    this.trees.set(treeSha, nextFiles);
    return treeSha;
  }

  async createCommit(
    _config: GitHubConfig,
    message: string,
    treeSha: string,
    parents: string[],
  ): Promise<string> {
    this.callCounts.createCommit++;
    const commitSha = `commit-${++this.seq}`;
    this.commits.set(commitSha, {
      sha: commitSha,
      treeSha,
      message,
      parents: [...parents],
    });
    return commitSha;
  }

  async updateBranchRef(_config: GitHubConfig, branch: string, commitSha: string): Promise<void> {
    this.callCounts.updateBranchRef++;
    if (this.failUpdateBranchRef422) {
      throw new GitHubApiError("Update is not a fast forward", 422, "non-fast-forward");
    }
    this.branches.set(branch, commitSha);
  }

  async createInitialFileViaContentsApi(
    config: GitHubConfig,
    path: string,
    contentBase64: string,
    message: string,
  ): Promise<{ commitSha: string; blobSha: string }> {
    this.callCounts.createInitialFileViaContentsApi++;
    this.initialContentsCalls.push({ path, message, branch: config.branch });

    const buffer = base64ToArrayBuffer(contentBase64);
    const bytes = new Uint8Array(buffer);
    const blobSha = await gitBlobSha1(bytes);
    this.blobs.set(blobSha, bytes);

    const treeFiles = new Map<string, string>([[path, blobSha]]);
    const treeSha = `tree-${++this.seq}`;
    this.trees.set(treeSha, treeFiles);

    const commitSha = `commit-${++this.seq}`;
    this.commits.set(commitSha, {
      sha: commitSha,
      treeSha,
      message,
      parents: [],
    });
    this.branches.set(config.branch, commitSha);

    return { commitSha, blobSha };
  }
}
