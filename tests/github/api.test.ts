import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { __resetObsidian, __setRequestUrlHandler } from "../mocks/obsidian";
import type { GitHubConfig } from "../../src/types";
import { GitHubApiError, GitHubClient, encodeRepoPath } from "../../src/github/api";
import { arrayBufferToBase64 } from "../../src/sync/hash";

function jsonResponse(status: number, body: unknown, textOverride?: string): RequestUrlResponse {
  const text = textOverride ?? JSON.stringify(body);
  return {
    status,
    headers: { "content-type": "application/json" },
    arrayBuffer: new ArrayBuffer(0),
    text,
    json: body,
  };
}

function makeConfig(overrides: Partial<GitHubConfig> = {}): GitHubConfig {
  return {
    repoOwner: "octocat",
    repoName: "obsidian-vault",
    branch: "main",
    githubToken: "github_pat_secret_123+abc/def=",
    ...overrides,
  };
}

describe("GitHub REST & Git Data API client", () => {
  beforeEach(() => {
    __resetObsidian();
  });

  it("encodes each segment of a vault path cleanly without encoding slashes", () => {
    expect(encodeRepoPath("Notas/Projeto Final/Café 2026.md")).toBe(
      "Notas/Projeto%20Final/Caf%C3%A9%202026.md",
    );
    expect(encodeRepoPath("root-note.md")).toBe("root-note.md");
    expect(encodeRepoPath("a+b/100% #nota?.md")).toBe("a%2Bb/100%25%20%23nota%3F.md");
  });

  describe("testConnection", () => {
    it("verifies push permissions, existing branch, required GitHub headers, and throw: false", async () => {
      const config = makeConfig();
      const seen: RequestUrlParam[] = [];

      __setRequestUrlHandler(async (params) => {
        seen.push(params);
        if (params.url === "https://api.github.com/repos/octocat/obsidian-vault") {
          return jsonResponse(200, {
            full_name: "octocat/obsidian-vault",
            permissions: { pull: true, push: true, admin: false },
          });
        }
        if (params.url === "https://api.github.com/repos/octocat/obsidian-vault/git/ref/heads/main") {
          return jsonResponse(200, {
            ref: "refs/heads/main",
            object: { sha: "abc123head", type: "commit" },
          });
        }
        throw new Error(`Unexpected URL: ${params.url}`);
      });

      const client = new GitHubClient({ delaysMs: [] });
      const result = await client.testConnection(config);

      expect(result.ok).toBe(true);
      expect(result.status).toBe(200);
      expect(result.repoFullName).toBe("octocat/obsidian-vault");
      expect(result.canPush).toBe(true);
      expect(result.branchExists).toBe(true);
      expect(result.isEmptyRepo).toBe(false);
      expect(result.headCommitSha).toBe("abc123head");
      expect(result.message.length).toBeGreaterThan(0);

      expect(seen).toHaveLength(2);
      for (const req of seen) {
        expect(req.method).toBe("GET");
        expect(req.throw).toBe(false);
        expect(req.headers).toEqual({
          Authorization: `Bearer ${config.githubToken}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        });
      }
    });

    it("returns ok: false when repository permissions are read-only", async () => {
      const config = makeConfig();

      __setRequestUrlHandler(async (params) => {
        if (params.url.endsWith("/repos/octocat/obsidian-vault")) {
          return jsonResponse(200, {
            full_name: "octocat/obsidian-vault",
            permissions: { pull: true, push: false },
          });
        }
        return jsonResponse(200, {
          object: { sha: "head-sha-1" },
        });
      });

      const client = new GitHubClient({ delaysMs: [] });
      const result = await client.testConnection(config);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(200);
      expect(result.canPush).toBe(false);
      expect(result.branchExists).toBe(true);
      expect(result.isEmptyRepo).toBe(false);
      expect(result.headCommitSha).toBe("head-sha-1");
      expect(result.message.toLowerCase()).toContain("leitura");
    });

    it("detects an empty repository (409 on branch ref) when push is permitted", async () => {
      const config = makeConfig();

      __setRequestUrlHandler(async (params) => {
        if (params.url.endsWith("/repos/octocat/obsidian-vault")) {
          return jsonResponse(200, {
            full_name: "octocat/obsidian-vault",
            permissions: { push: true },
          });
        }
        return jsonResponse(409, { message: "Git Repository is empty." });
      });

      const client = new GitHubClient({ delaysMs: [] });
      const result = await client.testConnection(config);

      expect(result.ok).toBe(true);
      expect(result.status).toBe(200);
      expect(result.canPush).toBe(true);
      expect(result.branchExists).toBe(false);
      expect(result.isEmptyRepo).toBe(true);
      expect(result.headCommitSha).toBeNull();
    });

    it("detects a missing branch (404 on branch ref) without throwing", async () => {
      const config = makeConfig({ branch: "vault/sync" });

      __setRequestUrlHandler(async (params) => {
        if (params.url.endsWith("/repos/octocat/obsidian-vault")) {
          return jsonResponse(200, {
            permissions: { push: true },
          });
        }
        expect(params.url).toBe(
          "https://api.github.com/repos/octocat/obsidian-vault/git/ref/heads/vault%2Fsync",
        );
        return jsonResponse(404, { message: "Not Found" });
      });

      const client = new GitHubClient({ delaysMs: [] });
      const result = await client.testConnection(config);

      expect(result.ok).toBe(true);
      expect(result.branchExists).toBe(false);
      expect(result.isEmptyRepo).toBe(false);
      expect(result.headCommitSha).toBeNull();
    });

    it("returns diagnostics without throwing and redacts raw and encoded tokens on 401/403", async () => {
      const config = makeConfig();
      const encodedToken = encodeURIComponent(config.githubToken);

      for (const status of [401, 403]) {
        __setRequestUrlHandler(async () =>
          jsonResponse(status, {
            message: `Denied for token=${config.githubToken} and q=${encodedToken}`,
          }),
        );

        const client = new GitHubClient({ delaysMs: [] });
        const result = await client.testConnection(config);

        expect(result.ok).toBe(false);
        expect(result.status).toBe(status);
        expect(result.canPush).toBe(false);
        expect(result.branchExists).toBe(false);
        expect(result.isEmptyRepo).toBe(false);
        expect(result.headCommitSha).toBeNull();
        expect(result.message).toContain("[REDACTED]");
        expect(result.message).not.toContain(config.githubToken);
        expect(result.message).not.toContain(encodedToken);
      }
    });

    it("catches unexpected network errors and sanitizes tokens", async () => {
      const config = makeConfig();

      __setRequestUrlHandler(async () => {
        throw new Error(`connectException using ${config.githubToken}`);
      });

      const client = new GitHubClient({ delaysMs: [] });
      const result = await client.testConnection(config);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(0);
      expect(result.message).toContain("[REDACTED]");
      expect(result.message).not.toContain(config.githubToken);
    });

    it("handles non-404/409 branch ref failure (e.g. 403 missing Contents permission) without throwing", async () => {
      const config = makeConfig();

      __setRequestUrlHandler(async (params) => {
        if (params.url.endsWith("/repos/octocat/obsidian-vault")) {
          return jsonResponse(200, {
            full_name: "octocat/obsidian-vault",
            permissions: { push: true },
          });
        }
        return jsonResponse(403, {
          message: `Resource not accessible by PAT ${config.githubToken}`,
        });
      });

      const client = new GitHubClient({ delaysMs: [] });
      const result = await client.testConnection(config);

      expect(result.ok).toBe(false);
      expect(result.status).toBe(403);
      expect(result.canPush).toBe(false);
      expect(result.message).toContain("[REDACTED]");
      expect(result.message).not.toContain(config.githubToken);
    });
  });

  describe("getBranchHead", () => {
    it("returns commitSha on 200 and null on 409 or 404", async () => {
      const config = makeConfig();
      const client = new GitHubClient({ delaysMs: [] });

      __setRequestUrlHandler(async (params) => {
        expect(params.url).toBe(
          "https://api.github.com/repos/octocat/obsidian-vault/git/ref/heads/feature%2Fmy%20branch",
        );
        return jsonResponse(200, { object: { sha: "commit-head-999" } });
      });
      await expect(client.getBranchHead(config, "feature/my branch")).resolves.toEqual({
        commitSha: "commit-head-999",
      });

      __setRequestUrlHandler(async () => jsonResponse(409, { message: "Git Repository is empty." }));
      await expect(client.getBranchHead(config, "main")).resolves.toBeNull();

      __setRequestUrlHandler(async () => jsonResponse(404, { message: "Not Found" }));
      await expect(client.getBranchHead(config, "main")).resolves.toBeNull();
    });

    it("throws GitHubApiError with sanitized token on 500 and auth errors", async () => {
      const config = makeConfig();
      const encodedToken = encodeURIComponent(config.githubToken);
      const client = new GitHubClient({ delaysMs: [] });

      __setRequestUrlHandler(async () =>
        jsonResponse(500, {
          message: `Internal failure raw=${config.githubToken} enc=${encodedToken}`,
        }),
      );

      let caught: unknown;
      try {
        await client.getBranchHead(config, "main");
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(GitHubApiError);
      const apiErr = caught as GitHubApiError;
      expect(apiErr.status).toBe(500);
      expect(apiErr.code).toBe("api-error");
      expect(apiErr.message).toContain("[REDACTED]");
      expect(apiErr.message).not.toContain(config.githubToken);
      expect(apiErr.message).not.toContain(encodedToken);

      __setRequestUrlHandler(async () => jsonResponse(401, { message: "Bad credentials" }));
      await expect(client.getBranchHead(config, "main")).rejects.toMatchObject({
        status: 401,
        code: "unauthorized",
      });

      __setRequestUrlHandler(async () => jsonResponse(403, { message: "Forbidden" }));
      await expect(client.getBranchHead(config, "main")).rejects.toMatchObject({
        status: 403,
        code: "forbidden",
      });
    });
  });

  describe("getCommit, getTreeRecursive, and getBlob", () => {
    it("reads commit metadata and filters tree entries to blobs while preserving truncated flag", async () => {
      const config = makeConfig();
      const client = new GitHubClient({ delaysMs: [] });

      __setRequestUrlHandler(async (params) => {
        if (params.url === "https://api.github.com/repos/octocat/obsidian-vault/git/commits/commit-1") {
          return jsonResponse(200, {
            sha: "commit-1",
            tree: { sha: "tree-1" },
          });
        }
        if (
          params.url ===
          "https://api.github.com/repos/octocat/obsidian-vault/git/trees/tree-1?recursive=1"
        ) {
          return jsonResponse(200, {
            sha: "tree-1",
            truncated: true,
            tree: [
              { path: "Notas", type: "tree", sha: "dir-sha" },
              { path: "submodule", type: "commit", sha: "sub-sha" },
              { path: "Notas/Café.md", type: "blob", sha: "blob-md" },
              { path: "Anexos/foto.png", type: "blob", sha: "blob-png" },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${params.url}`);
      });

      const commit = await client.getCommit(config, "commit-1");
      expect(commit).toEqual({ sha: "commit-1", treeSha: "tree-1" });

      const tree = await client.getTreeRecursive(config, commit.treeSha);
      expect(tree.truncated).toBe(true);
      expect(Array.from(tree.files.entries())).toEqual([
        ["Notas/Café.md", "blob-md"],
        ["Anexos/foto.png", "blob-png"],
      ]);
    });

    it("strips GitHub base64 newlines in getBlob and returns exact binary bytes", async () => {
      const config = makeConfig();
      const client = new GitHubClient({ delaysMs: [] });
      const originalBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
      const base64 = arrayBufferToBase64(originalBytes.buffer);
      const wrapped = base64.match(/.{1,4}/g)!.join("\r\n") + "\n";

      __setRequestUrlHandler(async (params) => {
        expect(params.url).toBe(
          "https://api.github.com/repos/octocat/obsidian-vault/git/blobs/blob-png",
        );
        return jsonResponse(200, {
          sha: "blob-png",
          encoding: "base64",
          content: wrapped,
        });
      });

      const buffer = await client.getBlob(config, "blob-png");
      expect(new Uint8Array(buffer)).toEqual(originalBytes);
    });

    it("handles empty blobs and maps 404/409/non-JSON responses to typed GitHubApiError", async () => {
      const config = makeConfig();
      const client = new GitHubClient({ delaysMs: [] });

      __setRequestUrlHandler(async () =>
        jsonResponse(200, { sha: "empty-blob", encoding: "base64", content: "" }),
      );
      const emptyBuf = await client.getBlob(config, "empty-blob");
      expect(emptyBuf.byteLength).toBe(0);

      __setRequestUrlHandler(async () => jsonResponse(404, { message: "Not Found" }));
      await expect(client.getCommit(config, "missing")).rejects.toMatchObject({
        status: 404,
        code: "not-found",
      });

      __setRequestUrlHandler(async () =>
        jsonResponse(409, { message: "Git Repository is empty." }),
      );
      await expect(client.getTreeRecursive(config, "empty")).rejects.toMatchObject({
        status: 409,
        code: "empty-repo",
      });

      __setRequestUrlHandler(async () => ({
        status: 502,
        headers: {},
        arrayBuffer: new ArrayBuffer(0),
        text: `<html>Bad Gateway ${config.githubToken}</html>`,
        get json(): unknown {
          throw new SyntaxError("Unexpected token < in JSON");
        },
      }));
      await expect(client.getBlob(config, "any")).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(GitHubApiError);
        const apiErr = err as GitHubApiError;
        expect(apiErr.status).toBe(502);
        expect(apiErr.code).toBe("api-error");
        expect(apiErr.message).toContain("[REDACTED]");
        expect(apiErr.message).not.toContain(config.githubToken);
        return true;
      });
    });
  });

  describe("Git Data writes and Contents API bootstrap", () => {
    it("creates blobs, trees (with/without base_tree and sha: null deletions), and commits", async () => {
      const config = makeConfig();
      const client = new GitHubClient({ delaysMs: [] });
      const requests: Array<{ url: string; method?: string; body: unknown; headers?: Record<string, string> }> =
        [];

      __setRequestUrlHandler(async (params) => {
        requests.push({
          url: params.url,
          method: params.method,
          body: typeof params.body === "string" ? JSON.parse(params.body) : params.body,
          headers: params.headers,
        });

        if (params.url.endsWith("/git/blobs")) {
          return jsonResponse(201, { sha: "new-blob-sha" });
        }
        if (params.url.endsWith("/git/trees")) {
          return jsonResponse(201, { sha: "new-tree-sha" });
        }
        if (params.url.endsWith("/git/commits")) {
          return jsonResponse(201, { sha: "new-commit-sha" });
        }
        throw new Error(`Unexpected URL: ${params.url}`);
      });

      const blobSha = await client.createBlob(config, "SGVsbG8=");
      expect(blobSha).toBe("new-blob-sha");

      const treeWithBase = await client.createTree(
        config,
        [
          { path: "Notas/Nova.md", sha: blobSha },
          { path: "Notas/Antiga.md", sha: null },
        ],
        "base-tree-sha",
      );
      expect(treeWithBase).toBe("new-tree-sha");

      const treeWithoutBase = await client.createTree(config, [{ path: "Notas/Nova.md", sha: blobSha }]);
      expect(treeWithoutBase).toBe("new-tree-sha");

      const commitSha = await client.createCommit(
        config,
        "vault sync [desktop]: 2026-12-07 19:00",
        treeWithBase,
        ["parent-1"],
      );
      expect(commitSha).toBe("new-commit-sha");

      expect(requests[0]).toMatchObject({
        url: "https://api.github.com/repos/octocat/obsidian-vault/git/blobs",
        method: "POST",
        body: { content: "SGVsbG8=", encoding: "base64" },
      });
      expect(requests[0].headers?.["Content-Type"]).toBe("application/json");

      expect(requests[1]).toMatchObject({
        url: "https://api.github.com/repos/octocat/obsidian-vault/git/trees",
        method: "POST",
        body: {
          base_tree: "base-tree-sha",
          tree: [
            { path: "Notas/Nova.md", mode: "100644", type: "blob", sha: "new-blob-sha" },
            { path: "Notas/Antiga.md", mode: "100644", type: "blob", sha: null },
          ],
        },
      });

      expect(requests[2].body).toEqual({
        tree: [{ path: "Notas/Nova.md", mode: "100644", type: "blob", sha: "new-blob-sha" }],
      });
      expect("base_tree" in (requests[2].body as Record<string, unknown>)).toBe(false);

      expect(requests[3]).toMatchObject({
        url: "https://api.github.com/repos/octocat/obsidian-vault/git/commits",
        method: "POST",
        body: {
          message: "vault sync [desktop]: 2026-12-07 19:00",
          tree: "new-tree-sha",
          parents: ["parent-1"],
        },
      });
    });

    it("sends force: false on updateBranchRef and maps 422/409 to non-fast-forward GitHubApiError", async () => {
      const config = makeConfig({ branch: "main" });
      const client = new GitHubClient({ delaysMs: [] });

      __setRequestUrlHandler(async (params) => {
        expect(params.url).toBe(
          "https://api.github.com/repos/octocat/obsidian-vault/git/refs/heads/main",
        );
        expect(params.method).toBe("PATCH");
        expect(JSON.parse(params.body as string)).toEqual({
          sha: "commit-2",
          force: false,
        });
        return jsonResponse(200, { ref: "refs/heads/main", object: { sha: "commit-2" } });
      });

      await expect(client.updateBranchRef(config, "main", "commit-2")).resolves.toBeUndefined();

      for (const status of [422, 409]) {
        __setRequestUrlHandler(async () =>
          jsonResponse(status, {
            message: `Update is not a fast forward (${config.githubToken})`,
          }),
        );

        let caught: unknown;
        try {
          await client.updateBranchRef(config, "main", "commit-2");
        } catch (err) {
          caught = err;
        }

        expect(caught).toBeInstanceOf(GitHubApiError);
        const apiErr = caught as GitHubApiError;
        expect(apiErr.status).toBe(status);
        expect(apiErr.code).toBe("non-fast-forward");
        expect(apiErr.message).toContain("[REDACTED]");
        expect(apiErr.message).not.toContain(config.githubToken);
      }
    });

    it("encodes nested UTF-8 paths cleanly in createInitialFileViaContentsApi and returns commitSha & blobSha", async () => {
      const config = makeConfig({ branch: "main" });
      const client = new GitHubClient({ delaysMs: [] });

      __setRequestUrlHandler(async (params) => {
        expect(params.method).toBe("PUT");
        expect(params.url).toBe(
          "https://api.github.com/repos/octocat/obsidian-vault/contents/Notas/Projeto%20Final/Caf%C3%A9%202026.md",
        );
        expect(params.headers?.["Content-Type"]).toBe("application/json");
        expect(JSON.parse(params.body as string)).toEqual({
          message: "vault sync [desktop]: 2026-12-07 19:00",
          content: "Q2Fmw6kgMjAyNg==",
          branch: "main",
        });

        return jsonResponse(201, {
          content: { sha: "initial-blob-sha" },
          commit: { sha: "initial-commit-sha" },
        });
      });

      const res = await client.createInitialFileViaContentsApi(
        config,
        "Notas/Projeto Final/Café 2026.md",
        "Q2Fmw6kgMjAyNg==",
        "vault sync [desktop]: 2026-12-07 19:00",
      );

      expect(res).toEqual({
        commitSha: "initial-commit-sha",
        blobSha: "initial-blob-sha",
      });
    });
  });

  describe("transient retry behavior", () => {
    it("retries transient network errors and 5xx responses on GET requests", async () => {
      const config = makeConfig();
      const client = new GitHubClient({ delaysMs: [0, 0] });
      let attempts = 0;

      __setRequestUrlHandler(async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("SocketException: Connection reset");
        }
        if (attempts === 2) {
          return jsonResponse(503, { message: "Service Unavailable" });
        }
        return jsonResponse(200, { object: { sha: "recovered-sha" } });
      });

      const head = await client.getBranchHead(config, "main");
      expect(head).toEqual({ commitSha: "recovered-sha" });
      expect(attempts).toBe(3);
    });

    it("retries testConnection repo lookup on transient 5xx and sanitizes tokens if retries exhaust", async () => {
      const config = makeConfig();
      const client = new GitHubClient({ delaysMs: [0] });
      let attempts = 0;

      __setRequestUrlHandler(async () => {
        attempts += 1;
        return jsonResponse(502, { message: `Bad Gateway (${config.githubToken})` });
      });

      const result = await client.testConnection(config);
      expect(attempts).toBe(2);
      expect(result.ok).toBe(false);
      expect(result.status).toBe(502);
      expect(result.message).toContain("[REDACTED]");
      expect(result.message).not.toContain(config.githubToken);
    });

    it("does not retry non-idempotent POST/PATCH/PUT requests on transient or 5xx failures", async () => {
      const config = makeConfig();
      const client = new GitHubClient({ delaysMs: [0, 0] });

      const createBlobSpy = vi.fn(async () => {
        throw new Error(`ECONNRESET ${config.githubToken}`);
      });
      __setRequestUrlHandler(createBlobSpy);

      await expect(client.createBlob(config, "SGVsbG8=")).rejects.toThrow("[REDACTED]");
      expect(createBlobSpy).toHaveBeenCalledTimes(1);

      const updateRefSpy = vi.fn(async () => jsonResponse(502, { message: "Bad Gateway" }));
      __setRequestUrlHandler(updateRefSpy);

      await expect(client.updateBranchRef(config, "main", "commit-2")).rejects.toMatchObject({
        status: 502,
        code: "api-error",
      });
      expect(updateRefSpy).toHaveBeenCalledTimes(1);
    });
  });
});
