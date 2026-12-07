import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { GITHUB_API_BASE } from "../../src/constants";
import {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  decodeUtf8,
  encodeUtf8,
  gitBlobSha1,
} from "../../src/sync/hash";

export type RequestHandler = (
  params: RequestUrlParam,
) => Promise<RequestUrlResponse> | RequestUrlResponse;

export interface InMemoryGitHubServerOptions {
  owner?: string;
  repo?: string;
  defaultBranch?: string;
  expectedToken?: string;
  canPush?: boolean;
}

export interface GitHubCommitRecord {
  sha: string;
  treeSha: string;
  parents: string[];
  message: string;
}

export interface RecordedHttpRequest {
  method: string;
  url: string;
  origin: string;
  pathname: string;
  search: string;
  headers: Record<string, string>;
  rawBody?: string;
  parsedBody?: unknown;
  status: number;
}

type RespondFn = (status: number, body: unknown) => RequestUrlResponse;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function decodePathSegments(rawPath: string): string {
  return rawPath
    .split("/")
    .map((segment) => decodeURIComponent(segment))
    .join("/");
}

function wrapGitHubBase64(base64: string): string {
  if (!base64) {
    return "";
  }
  const lines: string[] = [];
  for (let i = 0; i < base64.length; i += 60) {
    lines.push(base64.slice(i, i + 60));
  }
  return `${lines.join("\n")}\n`;
}

function buildJsonResponse(status: number, body: unknown): RequestUrlResponse {
  const text = JSON.stringify(body);
  const bytes = encodeUtf8(text);
  return {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
    arrayBuffer: new Uint8Array(bytes).buffer,
    text,
    json: body,
  };
}

function getHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  targetName: string,
): string | undefined {
  if (!headers) {
    return undefined;
  }
  const lowerTarget = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerTarget) {
      return value;
    }
  }
  return undefined;
}

function extractRawBody(body: RequestUrlParam["body"]): string | undefined {
  if (typeof body === "string") {
    return body;
  }
  if (body instanceof ArrayBuffer) {
    return decodeUtf8(new Uint8Array(body));
  }
  return undefined;
}

async function sha1Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(encodeUtf8(text));
  const digest = await globalThis.crypto.subtle.digest("SHA-1", bytes);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function computeTreeSha1(entries: ReadonlyMap<string, string>): Promise<string> {
  const sorted = Array.from(entries.entries()).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const serialized = sorted.map(([path, sha]) => `${path}\0${sha}`).join("\n");
  return sha1Hex(`tree\0${serialized}`);
}

async function computeCommitSha1(
  treeSha: string,
  parents: readonly string[],
  message: string,
  seq: number,
): Promise<string> {
  return sha1Hex(
    `commit\0tree=${treeSha}\nparents=${parents.join(",")}\nmessage=${message}\nseq=${seq}`,
  );
}

/**
 * In-memory GitHub REST + Git Data HTTP server wired through `__setRequestUrlHandler`
 * for end-to-end integration tests across `GitHubClient` and `httpRequest`.
 */
export class InMemoryGitHubHttpServer {
  private readonly owner: string;
  private readonly repo: string;
  private readonly defaultBranch: string;
  private expectedToken: string;
  private canPush: boolean;
  private truncatedTree = false;
  private seq = 0;

  private readonly blobs = new Map<string, Uint8Array>();
  private readonly trees = new Map<string, Map<string, string>>();
  private readonly commits = new Map<string, GitHubCommitRecord>();
  private readonly branches = new Map<string, string>();
  private readonly recordedRequests: RecordedHttpRequest[] = [];

  constructor(options: InMemoryGitHubServerOptions = {}) {
    this.owner = options.owner ?? "octocat";
    this.repo = options.repo ?? "obsidian-vault";
    this.defaultBranch = options.defaultBranch ?? "main";
    this.expectedToken = options.expectedToken ?? "github_pat_integration_secret_123";
    this.canPush = options.canPush ?? true;
  }

  /** Updates the expected Bearer token (useful to simulate token revocation / 401). */
  setExpectedToken(token: string): void {
    this.expectedToken = token;
  }

  /** Controls whether the configured repository allows write/push operations. */
  setCanPush(canPush: boolean): void {
    this.canPush = canPush;
  }

  /** Controls whether `GET /git/trees/{sha}?recursive=1` reports `truncated: true`. */
  setTruncatedTree(truncated: boolean): void {
    this.truncatedTree = truncated;
  }

  /** Seeds a commit directly on the server for pre-populated remote scenarios. */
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

    const treeSha = await computeTreeSha1(treeFiles);
    this.trees.set(treeSha, treeFiles);

    const parent = this.branches.get(branch);
    const parents = parent ? [parent] : [];
    const commitSha = await computeCommitSha1(treeSha, parents, message, ++this.seq);
    this.commits.set(commitSha, {
      sha: commitSha,
      treeSha,
      parents,
      message,
    });
    this.branches.set(branch, commitSha);

    return { commitSha, treeSha, blobShas };
  }

  /** Returns the chronological commit chain reachable from the given branch head. */
  getCommitHistory(branch = this.defaultBranch): GitHubCommitRecord[] {
    const headSha = this.branches.get(branch);
    if (!headSha) {
      return [];
    }

    const chain: GitHubCommitRecord[] = [];
    const visited = new Set<string>();
    let cursor: string | undefined = headSha;

    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const commit = this.commits.get(cursor);
      if (!commit) {
        break;
      }
      chain.push({
        sha: commit.sha,
        treeSha: commit.treeSha,
        parents: [...commit.parents],
        message: commit.message,
      });
      cursor = commit.parents[0];
    }

    return chain.reverse();
  }

  /** Returns a defensive copy of every file at the given branch head. */
  getRemoteFilesSnapshot(branch = this.defaultBranch): Map<string, Uint8Array> {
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

    const snapshot = new Map<string, Uint8Array>();
    const sortedPaths = Array.from(tree.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const path of sortedPaths) {
      const blobSha = tree.get(path);
      if (!blobSha) {
        continue;
      }
      const bytes = this.blobs.get(blobSha);
      if (bytes) {
        snapshot.set(path, new Uint8Array(bytes));
      }
    }
    return snapshot;
  }

  /** Returns the current commit SHA for the given branch, or null if missing/empty. */
  getBranchHeadSha(branch = this.defaultBranch): string | null {
    return this.branches.get(branch) ?? null;
  }

  /** Returns a copy of all recorded HTTP requests processed by the server. */
  getRecordedRequests(): RecordedHttpRequest[] {
    return this.recordedRequests.map((req) => ({
      ...req,
      headers: { ...req.headers },
    }));
  }

  /** Returns a handler compatible with `__setRequestUrlHandler`. */
  createHandler(): RequestHandler {
    return (params: RequestUrlParam) => this.handleRequest(params);
  }

  private isCommitAncestor(ancestorSha: string, descendantSha: string): boolean {
    const queue = [descendantSha];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current || visited.has(current)) {
        continue;
      }
      if (current === ancestorSha) {
        return true;
      }
      visited.add(current);
      const commit = this.commits.get(current);
      if (commit) {
        for (const parent of commit.parents) {
          if (!visited.has(parent)) {
            queue.push(parent);
          }
        }
      }
    }

    return false;
  }

  private authorizeRequest(
    headers: Record<string, string>,
    respond: RespondFn,
  ): RequestUrlResponse | null {
    const authHeader = getHeaderCaseInsensitive(headers, "authorization");
    if (!authHeader) {
      return respond(401, { message: "Requires authentication: missing Authorization header" });
    }
    if (!authHeader.startsWith("Bearer ")) {
      return respond(401, {
        message: `Bad credentials: unsupported authorization scheme (${authHeader})`,
      });
    }

    const providedToken = authHeader.slice("Bearer ".length);
    if (providedToken === this.expectedToken) {
      return null;
    }

    // Intentionally echo the rejected token so tests can verify GitHubClient redaction.
    const encoded = encodeURIComponent(providedToken);
    const tokenDiag = providedToken
      ? encoded !== providedToken
        ? `token=${providedToken} encoded=${encoded}`
        : `token=${providedToken}`
      : "empty bearer token";
    return respond(401, { message: `Bad credentials (${tokenDiag})` });
  }

  private resolveRepoSubpath(
    pathname: string,
    respond: RespondFn,
  ): { repoRest: string } | RequestUrlResponse {
    if (!pathname.startsWith("/repos/")) {
      return respond(404, { message: "Not Found" });
    }

    const afterRepos = pathname.slice("/repos/".length);
    const firstSlash = afterRepos.indexOf("/");
    if (firstSlash <= 0) {
      return respond(404, { message: "Not Found" });
    }

    const ownerSeg = afterRepos.slice(0, firstSlash);
    const afterOwner = afterRepos.slice(firstSlash + 1);
    const secondSlash = afterOwner.indexOf("/");
    const repoSeg = secondSlash >= 0 ? afterOwner.slice(0, secondSlash) : afterOwner;
    const repoRest = secondSlash >= 0 ? afterOwner.slice(secondSlash) : "";
    if (!repoSeg) {
      return respond(404, { message: "Not Found" });
    }

    let reqOwner: string;
    let reqRepo: string;
    try {
      reqOwner = decodeURIComponent(ownerSeg);
      reqRepo = decodeURIComponent(repoSeg);
    } catch {
      return respond(400, { message: "Malformed repository path encoding" });
    }

    if (reqOwner !== this.owner || reqRepo !== this.repo) {
      return respond(404, { message: "Not Found" });
    }

    return { repoRest };
  }

  private handleGetRoute(repoRest: string, respond: RespondFn): RequestUrlResponse {
    if (repoRest === "") {
      return respond(200, {
        full_name: `${this.owner}/${this.repo}`,
        permissions: { pull: true, push: this.canPush },
      });
    }

    if (repoRest.startsWith("/git/ref/heads/")) {
      const rawBranch = repoRest.slice("/git/ref/heads/".length);
      if (!rawBranch) {
        return respond(404, { message: "Not Found" });
      }
      let branch: string;
      try {
        branch = decodePathSegments(rawBranch);
      } catch {
        return respond(400, { message: "Malformed branch name encoding" });
      }

      if (this.commits.size === 0) {
        return respond(409, { message: "Git Repository is empty." });
      }
      const headSha = this.branches.get(branch);
      if (!headSha) {
        return respond(404, { message: "Not Found" });
      }
      return respond(200, {
        ref: `refs/heads/${branch}`,
        object: { sha: headSha, type: "commit" },
      });
    }

    if (repoRest.startsWith("/git/commits/")) {
      const rawSha = repoRest.slice("/git/commits/".length);
      if (!rawSha || rawSha.includes("/")) {
        return respond(404, { message: "Not Found" });
      }
      const commit = this.commits.get(decodeURIComponent(rawSha));
      if (!commit) {
        return respond(404, { message: "Not Found" });
      }
      return respond(200, {
        sha: commit.sha,
        message: commit.message,
        tree: { sha: commit.treeSha },
        parents: commit.parents.map((p) => ({ sha: p })),
      });
    }

    if (repoRest.startsWith("/git/trees/")) {
      const rawSha = repoRest.slice("/git/trees/".length);
      if (!rawSha || rawSha.includes("/")) {
        return respond(404, { message: "Not Found" });
      }
      const sha = decodeURIComponent(rawSha);
      const treeMap = this.trees.get(sha);
      if (!treeMap) {
        return respond(404, { message: "Not Found" });
      }

      const tree = Array.from(treeMap.entries())
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([path, blobSha]) => ({
          path,
          mode: "100644",
          type: "blob",
          sha: blobSha,
        }));

      return respond(200, { sha, tree, truncated: this.truncatedTree });
    }

    if (repoRest.startsWith("/git/blobs/")) {
      const rawSha = repoRest.slice("/git/blobs/".length);
      if (!rawSha || rawSha.includes("/")) {
        return respond(404, { message: "Not Found" });
      }
      const sha = decodeURIComponent(rawSha);
      const bytes = this.blobs.get(sha);
      if (!bytes) {
        return respond(404, { message: "Not Found" });
      }
      const base64 = arrayBufferToBase64(new Uint8Array(bytes).buffer);
      return respond(200, {
        sha,
        size: bytes.byteLength,
        encoding: "base64",
        content: wrapGitHubBase64(base64),
      });
    }

    return respond(404, { message: "Not Found" });
  }

  private async handlePostRoute(
    repoRest: string,
    parsedBody: unknown,
    respond: RespondFn,
  ): Promise<RequestUrlResponse> {
    if (!this.canPush) {
      return respond(403, { message: "Resource not accessible by personal access token" });
    }

    if (repoRest === "/git/blobs") {
      if (!isPlainRecord(parsedBody) || typeof parsedBody.content !== "string") {
        return respond(422, { message: "Missing blob content" });
      }
      if (parsedBody.encoding !== undefined && parsedBody.encoding !== "base64") {
        return respond(422, { message: `Unsupported blob encoding: ${String(parsedBody.encoding)}` });
      }
      const bytes = new Uint8Array(base64ToArrayBuffer(parsedBody.content));
      const sha = await gitBlobSha1(bytes);
      this.blobs.set(sha, bytes);
      return respond(201, { sha });
    }

    if (repoRest === "/git/trees") {
      if (!isPlainRecord(parsedBody) || !Array.isArray(parsedBody.tree)) {
        return respond(422, { message: "Invalid tree payload" });
      }

      let nextTree: Map<string, string>;
      if (parsedBody.base_tree !== undefined) {
        if (typeof parsedBody.base_tree !== "string") {
          return respond(422, { message: "Invalid base_tree" });
        }
        const baseTree = this.trees.get(parsedBody.base_tree);
        if (!baseTree) {
          return respond(422, { message: `base_tree not found: ${parsedBody.base_tree}` });
        }
        nextTree = new Map(baseTree);
      } else {
        nextTree = new Map<string, string>();
      }

      for (const entry of parsedBody.tree) {
        if (!isPlainRecord(entry) || typeof entry.path !== "string" || !entry.path) {
          return respond(422, { message: "Invalid tree entry" });
        }
        if (entry.sha === null) {
          nextTree.delete(entry.path);
        } else if (typeof entry.sha === "string") {
          if (!this.blobs.has(entry.sha)) {
            return respond(422, { message: `Blob not found: ${entry.sha}` });
          }
          nextTree.set(entry.path, entry.sha);
        } else {
          return respond(422, { message: `Invalid sha for path: ${entry.path}` });
        }
      }

      const treeSha = await computeTreeSha1(nextTree);
      this.trees.set(treeSha, nextTree);
      return respond(201, { sha: treeSha });
    }

    if (repoRest === "/git/commits") {
      if (
        !isPlainRecord(parsedBody) ||
        typeof parsedBody.message !== "string" ||
        typeof parsedBody.tree !== "string"
      ) {
        return respond(422, { message: "Invalid commit payload" });
      }
      if (!this.trees.has(parsedBody.tree)) {
        return respond(422, { message: `Tree not found: ${parsedBody.tree}` });
      }

      const parents: string[] = [];
      if (parsedBody.parents !== undefined) {
        if (!Array.isArray(parsedBody.parents)) {
          return respond(422, { message: "Invalid parents array" });
        }
        for (const parent of parsedBody.parents) {
          if (typeof parent !== "string" || !this.commits.has(parent)) {
            return respond(422, { message: `Parent commit not found: ${String(parent)}` });
          }
          parents.push(parent);
        }
      }

      const commitSha = await computeCommitSha1(
        parsedBody.tree,
        parents,
        parsedBody.message,
        ++this.seq,
      );
      this.commits.set(commitSha, {
        sha: commitSha,
        treeSha: parsedBody.tree,
        parents,
        message: parsedBody.message,
      });
      return respond(201, { sha: commitSha });
    }

    return respond(404, { message: "Not Found" });
  }

  private handlePatchRef(
    repoRest: string,
    parsedBody: unknown,
    respond: RespondFn,
  ): RequestUrlResponse {
    if (!this.canPush) {
      return respond(403, { message: "Resource not accessible by personal access token" });
    }

    const rawBranch = repoRest.slice("/git/refs/heads/".length);
    if (!rawBranch) {
      return respond(404, { message: "Not Found" });
    }
    let branch: string;
    try {
      branch = decodePathSegments(rawBranch);
    } catch {
      return respond(400, { message: "Malformed branch name encoding" });
    }

    if (!isPlainRecord(parsedBody) || typeof parsedBody.sha !== "string") {
      return respond(422, { message: "Invalid ref update payload" });
    }
    if (parsedBody.force !== false) {
      return respond(422, { message: "Force push is prohibited (force must be false)" });
    }
    if (!this.commits.has(parsedBody.sha)) {
      return respond(422, { message: `Commit not found: ${parsedBody.sha}` });
    }

    const currentHead = this.branches.get(branch);
    if (currentHead !== undefined && !this.isCommitAncestor(currentHead, parsedBody.sha)) {
      return respond(422, { message: "Update is not a fast forward" });
    }

    this.branches.set(branch, parsedBody.sha);
    return respond(200, {
      ref: `refs/heads/${branch}`,
      object: { sha: parsedBody.sha, type: "commit" },
    });
  }

  private async handlePutContents(
    repoRest: string,
    parsedBody: unknown,
    respond: RespondFn,
  ): Promise<RequestUrlResponse> {
    if (!this.canPush) {
      return respond(403, { message: "Resource not accessible by personal access token" });
    }

    const rawPath = repoRest.slice("/contents/".length);
    if (!rawPath) {
      return respond(400, { message: "Missing file path" });
    }
    let filePath: string;
    try {
      filePath = decodePathSegments(rawPath);
    } catch {
      return respond(400, { message: "Malformed file path encoding" });
    }

    if (
      !isPlainRecord(parsedBody) ||
      typeof parsedBody.content !== "string" ||
      typeof parsedBody.message !== "string"
    ) {
      return respond(422, { message: "Invalid contents payload" });
    }

    const branch =
      typeof parsedBody.branch === "string" && parsedBody.branch.trim()
        ? parsedBody.branch.trim()
        : this.defaultBranch;

    const bytes = new Uint8Array(base64ToArrayBuffer(parsedBody.content));
    const blobSha = await gitBlobSha1(bytes);
    this.blobs.set(blobSha, bytes);

    const currentHead = this.branches.get(branch);
    let nextTree: Map<string, string>;
    let parents: string[];

    if (currentHead) {
      const headCommit = this.commits.get(currentHead);
      const baseTree = headCommit ? this.trees.get(headCommit.treeSha) : undefined;
      nextTree = baseTree ? new Map(baseTree) : new Map<string, string>();
      if (nextTree.has(filePath)) {
        return respond(422, {
          message: `Invalid request: "sha" wasn't supplied for existing file ${filePath}`,
        });
      }
      nextTree.set(filePath, blobSha);
      parents = [currentHead];
    } else {
      nextTree = new Map<string, string>([[filePath, blobSha]]);
      parents = [];
    }

    const treeSha = await computeTreeSha1(nextTree);
    this.trees.set(treeSha, nextTree);

    const commitSha = await computeCommitSha1(treeSha, parents, parsedBody.message, ++this.seq);
    this.commits.set(commitSha, {
      sha: commitSha,
      treeSha,
      parents,
      message: parsedBody.message,
    });
    this.branches.set(branch, commitSha);

    return respond(201, {
      content: { path: filePath, sha: blobSha },
      commit: { sha: commitSha, message: parsedBody.message },
    });
  }

  private async handleRequest(params: RequestUrlParam): Promise<RequestUrlResponse> {
    const method = (params.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = { ...(params.headers ?? {}) };
    const rawBody = extractRawBody(params.body);

    let parsedBody: unknown;
    let bodyJsonInvalid = false;
    if (rawBody !== undefined) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        bodyJsonInvalid = true;
      }
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(params.url);
    } catch {
      throw new Error(`Invalid request URL: ${params.url}`);
    }

    if (parsedUrl.origin !== GITHUB_API_BASE) {
      throw new Error(
        `Blocked request to disallowed origin: ${parsedUrl.origin} (expected ${GITHUB_API_BASE})`,
      );
    }

    const respond: RespondFn = (status, body) => {
      this.recordedRequests.push({
        method,
        url: params.url,
        origin: parsedUrl.origin,
        pathname: parsedUrl.pathname,
        search: parsedUrl.search,
        headers,
        ...(rawBody !== undefined ? { rawBody } : {}),
        ...(parsedBody !== undefined ? { parsedBody } : {}),
        status,
      });
      return buildJsonResponse(status, body);
    };

    const authFailure = this.authorizeRequest(headers, respond);
    if (authFailure) {
      return authFailure;
    }

    if (bodyJsonInvalid) {
      return respond(400, { message: "Problems parsing JSON" });
    }

    const resolved = this.resolveRepoSubpath(parsedUrl.pathname, respond);
    if (!("repoRest" in resolved)) {
      return resolved;
    }

    if (method === "GET") {
      return this.handleGetRoute(resolved.repoRest, respond);
    }
    if (method === "POST") {
      return this.handlePostRoute(resolved.repoRest, parsedBody, respond);
    }
    if (method === "PATCH" && resolved.repoRest.startsWith("/git/refs/heads/")) {
      return this.handlePatchRef(resolved.repoRest, parsedBody, respond);
    }
    if (method === "PUT" && resolved.repoRest.startsWith("/contents/")) {
      return this.handlePutContents(resolved.repoRest, parsedBody, respond);
    }

    return respond(404, { message: "Not Found" });
  }
}
