import { describe, expect, it } from "vitest";
import { FAST_FORWARD_BLOCKED_MESSAGE, SyncEngine } from "../../src/sync/engine";
import { encodeUtf8, gitBlobSha1, sha256Hex } from "../../src/sync/hash";
import { StateStore } from "../../src/sync/state-store";
import type {
  ConflictResolutionChoice,
  ConflictResolverPort,
  GitHubConfig,
  PlatformPort,
  SyncState,
  SyncStatus,
} from "../../src/types";
import { FakeGitHub } from "../helpers/fake-github";
import { MemoryVault } from "../helpers/memory-vault";

function makeConfig(overrides: Partial<GitHubConfig> = {}): GitHubConfig {
  return {
    repoOwner: "octocat",
    repoName: "obsidian-vault",
    branch: "main",
    githubToken: "github_pat_secret_token_999",
    ...overrides,
  };
}

function makeConflictResolver(
  handler?: (input: {
    path: string;
    localContent: string;
    remoteContent: string;
  }) => Promise<ConflictResolutionChoice> | ConflictResolutionChoice,
): {
  conflicts: ConflictResolverPort;
  calls: Array<{ path: string; localContent: string; remoteContent: string }>;
} {
  const calls: Array<{ path: string; localContent: string; remoteContent: string }> = [];
  const conflicts: ConflictResolverPort = {
    resolveTextConflict: async (input) => {
      calls.push(input);
      if (handler) {
        return handler(input);
      }
      return "save-both";
    },
  };
  return { conflicts, calls };
}

function makePlatform(isMobile = false, now?: () => Date): PlatformPort {
  return {
    isMobile,
    now: now ?? (() => new Date("2026-12-07T15:04:00.000Z")),
  };
}

describe("SyncEngine", () => {
  describe("config validation, status transitions, and token sanitization", () => {
    it("throws clear PT-BR error before any GitHub call when required config fields are missing", async () => {
      const vault = new MemoryVault({ initialFiles: { "Nota.md": "hello" } });
      const github = new FakeGitHub();
      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const invalidConfigs: GitHubConfig[] = [
        makeConfig({ repoOwner: "   " }),
        makeConfig({ repoName: "" }),
        makeConfig({ branch: "" }),
        makeConfig({ githubToken: "  " }),
      ];

      for (const cfg of invalidConfigs) {
        const statuses: SyncStatus[] = [];
        await expect(
          engine.pull(cfg, {
            includeConfigDir: false,
            excludePatterns: [],
            onStatusChange: (s) => statuses.push(s),
          }),
        ).rejects.toThrow(/configuração|preencha/i);
        expect(statuses).toEqual(["error"]);

        const pushStatuses: SyncStatus[] = [];
        await expect(
          engine.push(cfg, {
            includeConfigDir: false,
            excludePatterns: [],
            onStatusChange: (s) => pushStatuses.push(s),
          }),
        ).rejects.toThrow(/configuração|preencha/i);
        expect(pushStatuses).toEqual(["error"]);
      }

      expect(github.totalCalls()).toBe(0);

      const spaceTokenStatuses: SyncStatus[] = [];
      let spaceTokenErr: unknown;
      try {
        await engine.pull(makeConfig({ githubToken: " " }), {
          includeConfigDir: false,
          excludePatterns: [],
          onStatusChange: (s, detail) => {
            spaceTokenStatuses.push(s);
            if (s === "error") {
              expect(detail).toBe(
                "Configuração incompleta: preencha Fine-grained PAT antes de sincronizar.",
              );
            }
          },
        });
      } catch (err) {
        spaceTokenErr = err;
      }
      expect(spaceTokenStatuses).toEqual(["error"]);
      expect((spaceTokenErr as Error).message).toBe(
        "Configuração incompleta: preencha Fine-grained PAT antes de sincronizar.",
      );
      expect((spaceTokenErr as Error).message).not.toContain("[REDACTED]");
    });

    it("sanitizes raw and URL-encoded PAT occurrences in propagated errors and status details", async () => {
      const secretToken = "ghp_secret+abc/def=123";
      const vault = new MemoryVault();
      const github = new FakeGitHub();
      github.getBranchHead = async () => {
        throw new Error(
          `Auth failed for token=${secretToken} encoded=${encodeURIComponent(secretToken)}`,
        );
      };
      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const errorDetails: Array<string | undefined> = [];
      let caughtError: unknown;
      try {
        await engine.pull(makeConfig({ githubToken: secretToken }), {
          includeConfigDir: false,
          excludePatterns: [],
          onStatusChange: (status, detail) => {
            if (status === "error") {
              errorDetails.push(detail);
            }
          },
        });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(Error);
      const message = (caughtError as Error).message;
      expect(message).not.toContain(secretToken);
      expect(message).not.toContain(encodeURIComponent(secretToken));
      expect(message).toContain("[REDACTED]");
      expect(errorDetails[0]).not.toContain(secretToken);
      expect(errorDetails[0]).toContain("[REDACTED]");
    });
  });

  describe("getLocalStatus (offline)", () => {
    it("computes created, modified, deleted, unchanged, and skippedUnsafe with zero GitHub calls", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "unchanged.md": "same",
          "modified.md": "new-body",
          "created.md": "brand-new",
          "bad:name.md": "unsafe",
          ".obsidian/plugins/manual-github-vault-sync/data.json": '{"githubToken":"secret"}',
          ".git/config": "[core]",
        },
      });
      const github = new FakeGitHub();
      await github.seedCommit("main", { "unchanged.md": "same" });
      const callsBefore = github.totalCalls();

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: "commit-1",
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "unchanged.md": {
            sha256: await sha256Hex(encodeUtf8("same")),
            gitBlobSha: await gitBlobSha1(encodeUtf8("same")),
            mtime: 1,
            size: 4,
          },
          "modified.md": {
            sha256: await sha256Hex(encodeUtf8("old-body")),
            gitBlobSha: await gitBlobSha1(encodeUtf8("old-body")),
            mtime: 1,
            size: 8,
          },
          "deleted.md": {
            sha256: await sha256Hex(encodeUtf8("gone")),
            gitBlobSha: await gitBlobSha1(encodeUtf8("gone")),
            mtime: 1,
            size: 4,
          },
        },
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const summary = await engine.getLocalStatus({
        includeConfigDir: true,
        excludePatterns: [],
      });

      expect(github.totalCalls()).toBe(callsBefore);
      expect(summary.created).toEqual(["created.md"]);
      expect(summary.modified).toEqual(["modified.md"]);
      expect(summary.deleted).toEqual(["deleted.md"]);
      expect(summary.unchangedCount).toBe(1);
      expect(summary.skippedUnsafe).toEqual([
        {
          path: "bad:name.md",
          kind: "windows-invalid",
          detail: 'illegal character in "bad:name.md"',
        },
      ]);
    });

    it("does not list newly excluded files or unsafe collisions in deleted", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          ".obsidian/app.json": '{"theme":"dark"}',
          "Privado/nota.md": "segredo",
          "Note.md": "synced",
          "note.md": "colliding",
          "Notas/normal.md": "ok",
        },
      });
      const github = new FakeGitHub();

      const normalMeta = vault.listVaultFiles().find((f) => f.path === "Notas/normal.md")!;
      const noteMeta = vault.listVaultFiles().find((f) => f.path === "Note.md")!;
      const privadoMeta = vault.listVaultFiles().find((f) => f.path === "Privado/nota.md")!;
      const configMeta = (await vault.listConfigFiles()).find(
        (f) => f.path === ".obsidian/app.json",
      )!;

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: "commit-1",
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          ".obsidian/app.json": {
            sha256: await sha256Hex(encodeUtf8('{"theme":"dark"}')),
            gitBlobSha: await gitBlobSha1(encodeUtf8('{"theme":"dark"}')),
            mtime: configMeta.mtime,
            size: configMeta.size,
          },
          "Privado/nota.md": {
            sha256: await sha256Hex(encodeUtf8("segredo")),
            gitBlobSha: await gitBlobSha1(encodeUtf8("segredo")),
            mtime: privadoMeta.mtime,
            size: privadoMeta.size,
          },
          "Note.md": {
            sha256: await sha256Hex(encodeUtf8("synced")),
            gitBlobSha: await gitBlobSha1(encodeUtf8("synced")),
            mtime: noteMeta.mtime,
            size: noteMeta.size,
          },
          "Notas/normal.md": {
            sha256: await sha256Hex(encodeUtf8("ok")),
            gitBlobSha: await gitBlobSha1(encodeUtf8("ok")),
            mtime: normalMeta.mtime,
            size: normalMeta.size,
          },
        },
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const summary = await engine.getLocalStatus({
        includeConfigDir: false,
        excludePatterns: ["Privado/*"],
      });

      expect(summary.deleted).toEqual([]);
      expect(summary.created).toEqual([]);
      expect(summary.modified).toEqual([]);
      expect(summary.unchangedCount).toBe(1);
      expect(summary.skippedUnsafe.map((u) => u.path)).toEqual(["Note.md", "note.md"]);
    });
  });

  describe("pull", () => {
    it("returns empty-repo when remote branch does not exist and surfaces corrupt-state warning if recovered", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          ".obsidian/plugins/manual-github-vault-sync/sync-state.json": "{not-valid-json",
        },
      });
      const github = new FakeGitHub();
      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });
      const statuses: SyncStatus[] = [];

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
        onStatusChange: (s) => statuses.push(s),
      });

      expect(result.status).toBe("empty-repo");
      expect(result.commitSha).toBeNull();
      expect(result.downloaded).toBe(0);
      expect(result.deleted).toBe(0);
      expect(result.conflictsResolved).toBe(0);
      expect(result.conflictCopiesCreated).toBe(0);
      expect(result.skippedUnsafe).toEqual([]);
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(statuses).toEqual(["pulling", "idle"]);
      expect(vault.hasFile(".obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json")).toBe(true);
    });

    it("returns up-to-date without fetching commit, tree, or blobs when commitSha matches state", async () => {
      const vault = new MemoryVault({ initialFiles: { "Note.md": "hello" } });
      const github = new FakeGitHub();
      const { commitSha, blobShas } = await github.seedCommit("main", { "Note.md": "hello" });

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Note.md": {
            sha256: await sha256Hex(encodeUtf8("hello")),
            gitBlobSha: blobShas["Note.md"],
            mtime: 100,
            size: 5,
          },
        },
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result).toEqual({
        status: "up-to-date",
        commitSha,
        downloaded: 0,
        deleted: 0,
        conflictsResolved: 0,
        conflictCopiesCreated: 0,
        skippedUnsafe: [],
        warnings: [],
      });
      expect(github.callCounts.getCommit).toBe(0);
      expect(github.callCounts.getTreeRecursive).toBe(0);
      expect(github.callCounts.getBlob).toBe(0);
    });

    it("aborts with explicit error when remote tree is truncated without modifying vault or sync-state", async () => {
      const vault = new MemoryVault({ initialFiles: { "Keep.md": "important local note" } });
      const github = new FakeGitHub({ truncatedTree: true });
      const c1 = await github.seedCommit("main", { "Keep.md": "important local note" });

      const stateStore = new StateStore(vault);
      const initialState: SyncState = {
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Keep.md": {
            sha256: await sha256Hex(encodeUtf8("important local note")),
            gitBlobSha: c1.blobShas["Keep.md"],
            mtime: 10,
            size: 20,
          },
        },
      };
      await stateStore.save(initialState);

      await github.seedCommit("main", { "Other.md": "new remote file" });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      await expect(
        engine.pull(makeConfig(), { includeConfigDir: false, excludePatterns: [] }),
      ).rejects.toThrow(/truncad/i);

      expect(vault.getText("Keep.md")).toBe("important local note");
      expect(vault.hasFile("Other.md")).toBe(false);
      expect((await stateStore.load()).state).toEqual(initialState);
      expect(github.callCounts.getBlob).toBe(0);
    });

    it("auto-creates nested parent folders with spaces and accents on Pull (Review Focus #3) and persists disk mtime/size", async () => {
      const vault = new MemoryVault();
      const github = new FakeGitHub();
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
      const accentedText = "# Café 2026\n\nAnotações do projeto final — ação & revisão.\n";
      const nestedPath = "Notas/Projeto Final/Café 2026.md";
      const binaryPath = "Anexos/Diagrama Final.png";

      const seeded = await github.seedCommit("main", {
        [nestedPath]: accentedText,
        [binaryPath]: pngBytes,
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.status).toBe("pulled");
      expect(result.commitSha).toBe(seeded.commitSha);
      expect(result.downloaded).toBe(2);
      expect(vault.hasFolder("Notas")).toBe(true);
      expect(vault.hasFolder("Notas/Projeto Final")).toBe(true);
      expect(vault.hasFolder("Anexos")).toBe(true);
      expect(vault.getText(nestedPath)).toBe(accentedText);
      expect(vault.getBinary(binaryPath)).toEqual(pngBytes);

      const loaded = await new StateStore(vault).load();
      expect(loaded.state.lastSyncedCommitSha).toBe(seeded.commitSha);
      expect(loaded.state.files[nestedPath]?.gitBlobSha).toBe(seeded.blobShas[nestedPath]);
      expect(loaded.state.files[binaryPath]?.sha256).toBe(await sha256Hex(pngBytes));

      const vaultMetaByPath = new Map(vault.listVaultFiles().map((m) => [m.path, m]));
      expect(loaded.state.files[nestedPath]?.mtime).toBe(vaultMetaByPath.get(nestedPath)?.mtime);
      expect(loaded.state.files[nestedPath]?.size).toBe(vaultMetaByPath.get(nestedPath)?.size);
      expect(loaded.state.files[binaryPath]?.mtime).toBe(vaultMetaByPath.get(binaryPath)?.mtime);
      expect(loaded.state.files[binaryPath]?.size).toBe(vaultMetaByPath.get(binaryPath)?.size);

      const statusAfter = await engine.getLocalStatus({
        includeConfigDir: false,
        excludePatterns: [],
      });
      expect(statusAfter).toEqual({
        created: [],
        modified: [],
        deleted: [],
        unchangedCount: 2,
        skippedUnsafe: [],
      });
    });

    it("filters remote hardcoded exclusions, user exclusions, and unsafe paths without downloading them", async () => {
      const vault = new MemoryVault();
      const github = new FakeGitHub();
      await github.seedCommit("main", {
        "Valida.md": "ok",
        ".obsidian/plugins/manual-github-vault-sync/data.json": '{"githubToken":"leaked"}',
        ".obsidian/plugins/manual-github-vault-sync/sync-state.json": "{}",
        ".git/config": "[core]",
        ".trash/discarded.md": "trash",
        "bad:remote.md": "illegal on windows",
        "Case.md": "upper",
        "case.md": "lower",
        "Cafe\u0301.md": "nfd",
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: true,
        excludePatterns: [".trash/*"],
      });

      expect(result.downloaded).toBe(1);
      expect(vault.getText("Valida.md")).toBe("ok");
      expect(vault.hasFile(".obsidian/plugins/manual-github-vault-sync/data.json")).toBe(false);
      expect(vault.hasFile(".git/config")).toBe(false);
      expect(vault.hasFile(".trash/discarded.md")).toBe(false);
      expect(vault.hasFile("bad:remote.md")).toBe(false);
      expect(vault.hasFile("Case.md")).toBe(false);
      expect(vault.hasFile("case.md")).toBe(false);
      expect(vault.hasFile("Cafe\u0301.md")).toBe(false);
      expect(result.skippedUnsafe.map((u) => u.path)).toEqual([
        "Case.md",
        "case.md",
        "bad:remote.md",
        "Cafe\u0301.md",
      ]);
      expect(github.callCounts.getBlob).toBe(1);
    });

    it("caps concurrent getBlob downloads at MAX_BLOB_CONCURRENCY (4)", async () => {
      const vault = new MemoryVault();
      const github = new FakeGitHub({ blobDelayMs: 15 });
      const files: Record<string, string> = {};
      for (let i = 0; i < 10; i++) {
        files[`note-${i}.md`] = `content-${i}`;
      }
      await github.seedCommit("main", files);

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.downloaded).toBe(10);
      expect(github.maxConcurrentGetBlob).toBeGreaterThan(1);
      expect(github.maxConcurrentGetBlob).toBeLessThanOrEqual(4);
    });

    it("does NOT mutate sync-state.json or local files when a getBlob call fails mid-pull (Review Focus #2)", async () => {
      const vault = new MemoryVault({ initialFiles: { "existing.md": "v1" } });
      const github = new FakeGitHub({ blobDelayMs: 5 });
      const c1 = await github.seedCommit("main", { "existing.md": "v1" });

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "existing.md": {
            sha256: await sha256Hex(encodeUtf8("v1")),
            gitBlobSha: c1.blobShas["existing.md"],
            mtime: 10,
            size: 2,
          },
        },
      });

      await github.seedCommit("main", {
        "existing.md": "v2",
        "new-a.md": "aaa",
        "new-b.md": "bbb",
        "new-c.md": "ccc",
        "new-d.md": "ddd",
      });
      github.setFailGetBlob((_sha, callIndex) => callIndex === 3);

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      await expect(
        engine.pull(makeConfig(), { includeConfigDir: false, excludePatterns: [] }),
      ).rejects.toThrow();

      expect(vault.getText("existing.md")).toBe("v1");
      expect(vault.hasFile("new-a.md")).toBe(false);
      expect(vault.hasFile("new-b.md")).toBe(false);
      expect((await stateStore.load()).state.lastSyncedCommitSha).toBe(c1.commitSha);
    });

    it("deletes unchanged local files for remote-deleted and preserves local files if modified", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "to-delete.md": "clean",
          "keep-edited.md": "edited locally",
          "stay.md": "still here",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", {
        "to-delete.md": "clean",
        "keep-edited.md": "original",
        "stay.md": "still here",
      });

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "to-delete.md": {
            sha256: await sha256Hex(encodeUtf8("clean")),
            gitBlobSha: c1.blobShas["to-delete.md"],
            mtime: vault.listVaultFiles().find((f) => f.path === "to-delete.md")!.mtime,
            size: 5,
          },
          "keep-edited.md": {
            sha256: await sha256Hex(encodeUtf8("original")),
            gitBlobSha: c1.blobShas["keep-edited.md"],
            mtime: 1,
            size: 8,
          },
          "stay.md": {
            sha256: await sha256Hex(encodeUtf8("still here")),
            gitBlobSha: c1.blobShas["stay.md"],
            mtime: vault.listVaultFiles().find((f) => f.path === "stay.md")!.mtime,
            size: 10,
          },
        },
      });

      // Remote commit deletes both to-delete.md and keep-edited.md
      const c2 = await github.seedCommit("main", {
        "stay.md": "still here",
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.status).toBe("pulled");
      expect(result.commitSha).toBe(c2.commitSha);
      expect(result.deleted).toBe(1);
      expect(vault.hasFile("to-delete.md")).toBe(false);
      expect(vault.getText("keep-edited.md")).toBe("edited locally");
      expect(result.warnings.length).toBeGreaterThan(0);

      const loaded = await stateStore.load();
      expect(loaded.state.files["to-delete.md"]).toBeUndefined();
      expect(loaded.state.files["keep-edited.md"]).toBeUndefined();

      const localStatus = await engine.getLocalStatus({
        includeConfigDir: false,
        excludePatterns: [],
      });
      expect(localStatus.created).toEqual(["keep-edited.md"]);
    });

    it("handles binary conflict automatically without calling ConflictResolverPort and creates non-colliding .conflict-remote copy", async () => {
      const localPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
      const remotePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02]);
      const basePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]);

      const vault = new MemoryVault({
        initialFiles: {
          "Imagens/foto.png": localPng,
          "Imagens/foto.conflict-remote.png": new Uint8Array([0x00, 0xff]),
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", { "Imagens/foto.png": basePng });

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Imagens/foto.png": {
            sha256: await sha256Hex(basePng),
            gitBlobSha: c1.blobShas["Imagens/foto.png"],
            mtime: 1,
            size: basePng.byteLength,
          },
        },
      });

      await github.seedCommit("main", { "Imagens/foto.png": remotePng });

      const { conflicts, calls } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(calls).toHaveLength(0);
      expect(result.conflictsResolved).toBe(1);
      expect(result.conflictCopiesCreated).toBe(1);
      expect(vault.getBinary("Imagens/foto.png")).toEqual(localPng);
      expect(vault.getBinary("Imagens/foto.conflict-remote-2.png")).toEqual(remotePng);
    });

    it("invokes ConflictResolverPort for text conflicts and handles keep-local, use-remote, and save-both", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "keep.md": "local keep",
          "remote.md": "local overwritten",
          "both.md": "local both",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", {
        "keep.md": "base keep",
        "remote.md": "base remote",
        "both.md": "base both",
      });

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "keep.md": {
            sha256: await sha256Hex(encodeUtf8("base keep")),
            gitBlobSha: c1.blobShas["keep.md"],
            mtime: 1,
            size: 9,
          },
          "remote.md": {
            sha256: await sha256Hex(encodeUtf8("base remote")),
            gitBlobSha: c1.blobShas["remote.md"],
            mtime: 1,
            size: 11,
          },
          "both.md": {
            sha256: await sha256Hex(encodeUtf8("base both")),
            gitBlobSha: c1.blobShas["both.md"],
            mtime: 1,
            size: 9,
          },
        },
      });

      const c2 = await github.seedCommit("main", {
        "keep.md": "remote keep",
        "remote.md": "remote winner",
        "both.md": "remote both",
      });

      const statuses: SyncStatus[] = [];
      const { conflicts, calls } = makeConflictResolver(async ({ path }) => {
        if (path === "keep.md") return "keep-local";
        if (path === "remote.md") return "use-remote";
        return "save-both";
      });
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
        onStatusChange: (s) => statuses.push(s),
      });

      expect(statuses[0]).toBe("pulling");
      expect(statuses).toContain("conflict");
      expect(statuses[statuses.length - 1]).toBe("idle");
      expect(calls).toEqual([
        { path: "both.md", localContent: "local both", remoteContent: "remote both" },
        { path: "keep.md", localContent: "local keep", remoteContent: "remote keep" },
        { path: "remote.md", localContent: "local overwritten", remoteContent: "remote winner" },
      ]);
      expect(result.conflictsResolved).toBe(3);
      expect(result.conflictCopiesCreated).toBe(1);
      expect(vault.getText("keep.md")).toBe("local keep");
      expect(vault.getText("remote.md")).toBe("remote winner");
      expect(vault.getText("both.md")).toBe("local both");
      expect(vault.getText("both.conflict-remote.md")).toBe("remote both");

      const statusAfter = await engine.getLocalStatus({
        includeConfigDir: false,
        excludePatterns: [],
      });
      expect(statusAfter.created).toEqual(["both.conflict-remote.md"]);
      expect(statusAfter.modified).toEqual(["both.md", "keep.md"]);
      expect(statusAfter.unchangedCount).toBe(1);

      // A subsequent pull on a commit that adds an unrelated file must NOT re-prompt keep.md / both.md
      await github.seedCommit("main", {
        "keep.md": "remote keep",
        "remote.md": "remote winner",
        "both.md": "remote both",
        "unrelated.md": "hi",
      });
      const callsBeforeSecondPull = calls.length;
      const secondPull = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });
      expect(secondPull.downloaded).toBe(1);
      expect(calls.length).toBe(callsBeforeSecondPull);
      expect(secondPull.commitSha).not.toBe(c2.commitSha);
    });

    it("handles text conflict where file was deleted locally and modified remotely without crashing", async () => {
      const vault = new MemoryVault();
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", { "deleted-local.md": "base" });

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "deleted-local.md": {
            sha256: await sha256Hex(encodeUtf8("base")),
            gitBlobSha: c1.blobShas["deleted-local.md"],
            mtime: 1,
            size: 4,
          },
        },
      });

      await github.seedCommit("main", { "deleted-local.md": "remote edited" });

      const { conflicts, calls } = makeConflictResolver(
        async (): Promise<ConflictResolutionChoice> => "use-remote",
      );
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(calls).toEqual([
        { path: "deleted-local.md", localContent: "", remoteContent: "remote edited" },
      ]);
      expect(result.conflictsResolved).toBe(1);
      expect(vault.getText("deleted-local.md")).toBe("remote edited");
    });

    it("recognizes identical files on bootstrap Pull without sync-state.json and avoids unnecessary getBlob", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "Identical.md": "same content\n",
          "Diverged.md": "local version",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", {
        "Identical.md": "same content\n",
        "Diverged.md": "remote version",
        "RemoteOnly.md": "new note",
      });

      const { conflicts, calls } = makeConflictResolver(
        async (): Promise<ConflictResolutionChoice> => "keep-local",
      );
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.downloaded).toBe(1);
      expect(result.conflictsResolved).toBe(1);
      expect(github.callCounts.getBlob).toBe(2); // Only Diverged.md and RemoteOnly.md
      expect(calls).toHaveLength(1);
      expect(calls[0].path).toBe("Diverged.md");

      const state = (await new StateStore(vault).load()).state;
      expect(state.lastSyncedCommitSha).toBe(c1.commitSha);
      expect(state.files["Identical.md"]?.gitBlobSha).toBe(c1.blobShas["Identical.md"]);
    });

    it("preserves already-synced Note.md and its state entry with a warning when remote introduces case-colliding note.md", async () => {
      const vault = new MemoryVault({ initialFiles: { "Note.md": "synced body" } });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", { "Note.md": "synced body" });

      const meta = vault.listVaultFiles().find((f) => f.path === "Note.md")!;
      const stateStore = new StateStore(vault);
      const originalEntry = {
        sha256: await sha256Hex(encodeUtf8("synced body")),
        gitBlobSha: c1.blobShas["Note.md"],
        mtime: meta.mtime,
        size: meta.size,
      };
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Note.md": originalEntry,
        },
      });

      const c2 = await github.seedCommit("main", {
        "Note.md": "synced body",
        "note.md": "colliding sibling",
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.status).toBe("pulled");
      expect(result.commitSha).toBe(c2.commitSha);
      expect(result.deleted).toBe(0);
      expect(result.skippedUnsafe.map((u) => u.path)).toEqual(["Note.md", "note.md"]);
      expect(result.warnings.some((w) => w.includes("Note.md"))).toBe(true);
      expect(vault.getText("Note.md")).toBe("synced body");
      expect(vault.hasFile("note.md")).toBe(false);

      const nextState = (await stateStore.load()).state;
      expect(nextState.files["Note.md"]).toEqual(originalEntry);
    });

    it("deletes remote-deleted paths before writing remote-created paths on remote case-only rename", async () => {
      const vault = new MemoryVault({ initialFiles: { "note.md": "hello" } });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", { "note.md": "hello" });

      const meta = vault.listVaultFiles().find((f) => f.path === "note.md")!;
      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "note.md": {
            sha256: await sha256Hex(encodeUtf8("hello")),
            gitBlobSha: c1.blobShas["note.md"],
            mtime: meta.mtime,
            size: meta.size,
          },
        },
      });

      await github.seedCommit("main", { "Note.md": "hello renamed" });

      const ops: string[] = [];
      const origDelete = vault.deleteFile.bind(vault);
      const origWriteBinary = vault.writeBinary.bind(vault);
      vault.deleteFile = async (path: string) => {
        ops.push(`delete:${path}`);
        return origDelete(path);
      };
      vault.writeBinary = async (path: string, data: ArrayBuffer) => {
        ops.push(`write:${path}`);
        return origWriteBinary(path, data);
      };

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.deleted).toBe(1);
      expect(result.downloaded).toBe(1);
      expect(ops).toEqual(["delete:note.md", "write:Note.md"]);
      expect(vault.hasFile("note.md")).toBe(false);
      expect(vault.getText("Note.md")).toBe("hello renamed");
    });

    it("skips remote-created Note.md with a warning instead of throwing when local vault has untracked case-colliding Note.md and note.md", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "Note.md": "local upper",
          "note.md": "local lower",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", {
        "Note.md": "remote content",
        "Clean.md": "clean remote",
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.status).toBe("pulled");
      expect(result.commitSha).toBe(c1.commitSha);
      expect(result.downloaded).toBe(1);
      expect(result.skippedUnsafe.map((u) => u.path)).toEqual(["Note.md", "note.md"]);
      expect(result.warnings.some((w) => w.includes("Note.md"))).toBe(true);
      expect(vault.getText("Note.md")).toBe("local upper");
      expect(vault.getText("note.md")).toBe("local lower");
      expect(vault.getText("Clean.md")).toBe("clean remote");

      const state = (await new StateStore(vault).load()).state;
      expect(state.files["Note.md"]).toBeUndefined();
      expect(state.files["Clean.md"]?.gitBlobSha).toBe(c1.blobShas["Clean.md"]);
    });

    it("skips remote-created note.md with case-collision warning and preserves local-created Note.md", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "Note.md": "local brand new note",
        },
      });
      const github = new FakeGitHub();
      await github.seedCommit("main", {
        "note.md": "remote lowercase note",
        "Other.md": "safe remote note",
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.status).toBe("pulled");
      expect(result.downloaded).toBe(1);
      expect(result.skippedUnsafe).toEqual([
        expect.objectContaining({ path: "note.md", kind: "case-collision" }),
      ]);
      expect(result.warnings.some((w) => w.includes("note.md"))).toBe(true);
      expect(vault.getText("Note.md")).toBe("local brand new note");
      expect(vault.hasFile("note.md")).toBe(false);
      expect(vault.getText("Other.md")).toBe("safe remote note");
      expect(github.callCounts.getBlob).toBe(1);
    });

    it("skips remote-created note.md with case-collision warning when Note.md is modified locally and deleted remotely", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "Note.md": "locally edited content",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", {
        "Note.md": "base content",
      });

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Note.md": {
            sha256: await sha256Hex(encodeUtf8("base content")),
            gitBlobSha: c1.blobShas["Note.md"],
            mtime: 1,
            size: 12,
          },
        },
      });

      await github.seedCommit("main", {
        "note.md": "remote colliding replacement",
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.downloaded).toBe(0);
      expect(result.skippedUnsafe).toEqual([
        expect.objectContaining({ path: "note.md", kind: "case-collision" }),
      ]);
      expect(result.warnings.some((w) => w.includes("note.md"))).toBe(true);
      expect(vault.getText("Note.md")).toBe("locally edited content");
      expect(vault.hasFile("note.md")).toBe(false);
      expect(github.callCounts.getBlob).toBe(0);
    });

    it("skips remote-modified note.md conflict with case-collision when local renamed note.md to Note.md", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "Note.md": "renamed locally",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", {
        "note.md": "base content",
      });

      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "note.md": {
            sha256: await sha256Hex(encodeUtf8("base content")),
            gitBlobSha: c1.blobShas["note.md"],
            mtime: 1,
            size: 12,
          },
        },
      });

      await github.seedCommit("main", {
        "note.md": "remote updated lowercase",
      });

      const { conflicts, calls } = makeConflictResolver(
        async (): Promise<ConflictResolutionChoice> => "use-remote",
      );
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(calls).toHaveLength(0);
      expect(result.downloaded).toBe(0);
      expect(result.skippedUnsafe).toEqual([
        expect.objectContaining({ path: "note.md", kind: "case-collision" }),
      ]);
      expect(result.warnings.some((w) => w.includes("note.md"))).toBe(true);
      expect(vault.getText("Note.md")).toBe("renamed locally");
      expect(vault.hasFile("note.md")).toBe(false);
      expect(github.callCounts.getBlob).toBe(0);
    });

    it("ignores case-variant hardcoded remote paths and blocks traversal/dot segments in poisoned remote tree", async () => {
      const vault = new MemoryVault();
      const github = new FakeGitHub();
      await github.seedCommit("main", {
        "Valid.md": "clean",
        ".OBSIDIAN/plugins/manual-github-vault-sync/data.json": '{"githubToken":"poison"}',
        ".GIT/config": "[core]\n",
        "../evil.md": "escape",
        "a/./b.md": "dot",
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.pull(makeConfig(), {
        includeConfigDir: true,
        excludePatterns: [],
      });

      expect(result.downloaded).toBe(1);
      expect(vault.getText("Valid.md")).toBe("clean");
      expect(vault.hasFile(".OBSIDIAN/plugins/manual-github-vault-sync/data.json")).toBe(false);
      expect(vault.hasFile(".GIT/config")).toBe(false);
      expect(vault.hasFile("../evil.md")).toBe(false);
      expect(vault.hasFile("a/./b.md")).toBe(false);
      expect(result.skippedUnsafe).toEqual([
        { path: "../evil.md", kind: "windows-invalid", detail: "invalid path segment" },
        { path: "a/./b.md", kind: "windows-invalid", detail: "invalid path segment" },
      ]);
      expect(github.callCounts.getBlob).toBe(1);
    });
  });

  describe("push", () => {
    it("blocks push with exact Fast-Forward message when remote HEAD differs from lastSyncedCommitSha", async () => {
      const vault = new MemoryVault({ initialFiles: { "Note.md": "local edit" } });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", { "Note.md": "v1" });
      await github.seedCommit("main", { "Note.md": "v2 from other device" });

      const stateStore = new StateStore(vault);
      const savedState: SyncState = {
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Note.md": {
            sha256: await sha256Hex(encodeUtf8("v1")),
            gitBlobSha: c1.blobShas["Note.md"],
            mtime: 1,
            size: 2,
          },
        },
      };
      await stateStore.save(savedState);

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });
      const statuses: SyncStatus[] = [];

      await expect(
        engine.push(makeConfig(), {
          includeConfigDir: false,
          excludePatterns: [],
          onStatusChange: (s) => statuses.push(s),
        }),
      ).rejects.toThrow(FAST_FORWARD_BLOCKED_MESSAGE);

      expect(FAST_FORWARD_BLOCKED_MESSAGE).toBe(
        "Push bloqueado: existem alterações mais recentes no GitHub que ainda não foram baixadas. Execute o comando PULL antes de enviar.",
      );
      expect(statuses).toEqual(["pushing", "error"]);
      expect(github.callCounts.createBlob).toBe(0);
      expect(github.callCounts.createCommit).toBe(0);
      expect((await stateStore.load()).state).toEqual(savedState);
    });

    it("throws error without modifying state when remote branch is missing but local state has lastSyncedCommitSha", async () => {
      const vault = new MemoryVault({ initialFiles: { "Note.md": "hello" } });
      const github = new FakeGitHub();
      const stateStore = new StateStore(vault);
      const savedState: SyncState = {
        lastSyncedCommitSha: "commit-old",
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {},
      };
      await stateStore.save(savedState);

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      await expect(
        engine.push(makeConfig(), { includeConfigDir: false, excludePatterns: [] }),
      ).rejects.toThrow();
      expect(github.callCounts.createInitialFileViaContentsApi).toBe(0);
      expect((await stateStore.load()).state).toEqual(savedState);
    });

    it("returns no-changes when there are no local creations, modifications, or deletions", async () => {
      const vault = new MemoryVault({ initialFiles: { "Note.md": "same" } });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", { "Note.md": "same" });

      const meta = vault.listVaultFiles()[0];
      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Note.md": {
            sha256: await sha256Hex(encodeUtf8("same")),
            gitBlobSha: c1.blobShas["Note.md"],
            mtime: meta.mtime,
            size: meta.size,
          },
        },
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.push(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result).toEqual({
        status: "no-changes",
        commitSha: c1.commitSha,
        uploaded: 0,
        deleted: 0,
        bootstrappedEmptyRepo: false,
        skippedUnsafe: [],
      });
      expect(github.callCounts.createBlob).toBe(0);
      expect(github.callCounts.createCommit).toBe(0);
    });

    it("bootstraps an empty repository with 1 file via createInitialFileViaContentsApi", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "Notas/Projeto Final/Café 2026.md": "conteúdo inicial",
        },
      });
      const github = new FakeGitHub();
      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(false, () => new Date("2026-12-07T18:05:00.000Z")),
      });

      const result = await engine.push(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.status).toBe("pushed");
      expect(result.bootstrappedEmptyRepo).toBe(true);
      expect(result.uploaded).toBe(1);
      expect(result.deleted).toBe(0);
      expect(github.callCounts.createInitialFileViaContentsApi).toBe(1);
      expect(github.callCounts.createBlob).toBe(0);
      expect(github.callCounts.createTree).toBe(0);
      expect(github.initialContentsCalls[0]).toEqual({
        path: "Notas/Projeto Final/Café 2026.md",
        message: "vault sync [desktop]: 2026-12-07 18:05",
        branch: "main",
      });

      const state = (await new StateStore(vault).load()).state;
      expect(state.lastSyncedCommitSha).toBe(result.commitSha);
      expect(state.files["Notas/Projeto Final/Café 2026.md"]?.sha256).toBe(
        await sha256Hex(encodeUtf8("conteúdo inicial")),
      );
    });

    it("bootstraps an empty repository with multiple files (Contents API + atomic Git Data commit) and enforces exclusions", async () => {
      const files: Record<string, string> = {
        "Notas/Projeto Final/Café 2026.md": "café",
        ".obsidian/plugins/manual-github-vault-sync/data.json": '{"githubToken":"secret"}',
        ".obsidian/plugins/manual-github-vault-sync/sync-state.json": "{}",
        ".git/HEAD": "ref: refs/heads/main",
      };
      for (let i = 0; i < 6; i++) {
        files[`docs/file-${i}.md`] = `body-${i}`;
      }

      const vault = new MemoryVault({ initialFiles: files });
      const github = new FakeGitHub({ blobDelayMs: 10 });
      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(true, () => new Date("2026-12-07T09:07:00.000Z")),
      });

      const result = await engine.push(makeConfig(), {
        includeConfigDir: true,
        excludePatterns: [],
      });

      expect(result.status).toBe("pushed");
      expect(result.bootstrappedEmptyRepo).toBe(true);
      expect(result.uploaded).toBe(7);
      expect(github.callCounts.createInitialFileViaContentsApi).toBe(1);
      expect(github.initialContentsCalls[0].path).toBe("Notas/Projeto Final/Café 2026.md");
      expect(github.initialContentsCalls[0].message).toBe("vault sync [mobile]: 2026-12-07 09:07");
      expect(github.callCounts.createBlob).toBe(6);
      expect(github.maxConcurrentCreateBlob).toBeLessThanOrEqual(4);
      expect(github.callCounts.createTree).toBe(1);
      expect(github.callCounts.createCommit).toBe(1);
      expect(github.callCounts.updateBranchRef).toBe(1);

      const remoteFiles = github.getHeadFiles("main");
      expect(Array.from(remoteFiles.keys()).sort()).toEqual([
        "Notas/Projeto Final/Café 2026.md",
        "docs/file-0.md",
        "docs/file-1.md",
        "docs/file-2.md",
        "docs/file-3.md",
        "docs/file-4.md",
        "docs/file-5.md",
      ]);
    });

    it("executes standard atomic push with created, modified, and deleted (sha: null) and caps createBlob concurrency <= 4", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "keep.md": "unchanged",
          "modified.md": "updated text",
          "created-1.md": "c1",
          "created-2.md": "c2",
          "created-3.md": "c3",
          "created-4.md": "c4",
          "created-5.md": "c5",
        },
      });
      const github = new FakeGitHub({ blobDelayMs: 10 });
      const c1 = await github.seedCommit("main", {
        "keep.md": "unchanged",
        "modified.md": "old text",
        "deleted.md": "to remove",
      });

      const keepMeta = vault.listVaultFiles().find((f) => f.path === "keep.md")!;
      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "keep.md": {
            sha256: await sha256Hex(encodeUtf8("unchanged")),
            gitBlobSha: c1.blobShas["keep.md"],
            mtime: keepMeta.mtime,
            size: keepMeta.size,
          },
          "modified.md": {
            sha256: await sha256Hex(encodeUtf8("old text")),
            gitBlobSha: c1.blobShas["modified.md"],
            mtime: 1,
            size: 8,
          },
          "deleted.md": {
            sha256: await sha256Hex(encodeUtf8("to remove")),
            gitBlobSha: c1.blobShas["deleted.md"],
            mtime: 1,
            size: 9,
          },
        },
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(false, () => new Date("2026-12-07T21:30:00.000Z")),
      });
      const statuses: SyncStatus[] = [];

      const result = await engine.push(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
        onStatusChange: (s) => statuses.push(s),
      });

      expect(statuses).toEqual(["pushing", "idle"]);
      expect(result).toEqual({
        status: "pushed",
        commitSha: result.commitSha,
        uploaded: 6,
        deleted: 1,
        bootstrappedEmptyRepo: false,
        skippedUnsafe: [],
      });
      expect(github.callCounts.createBlob).toBe(6);
      expect(github.maxConcurrentCreateBlob).toBeGreaterThan(1);
      expect(github.maxConcurrentCreateBlob).toBeLessThanOrEqual(4);

      const treeCall = github.createdTreeEntries[0];
      expect(treeCall.entries.find((e) => e.path === "deleted.md")).toEqual({
        path: "deleted.md",
        sha: null,
        mode: "100644",
        type: "blob",
      });

      const commitRecord = github.getCommitRecord(result.commitSha!);
      expect(commitRecord?.message).toMatch(/^vault sync \[(desktop|mobile)\]: \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
      expect(commitRecord?.message).toBe("vault sync [desktop]: 2026-12-07 21:30");

      const remoteFiles = github.getHeadFiles("main");
      expect(remoteFiles.has("deleted.md")).toBe(false);
      expect(new TextDecoder().decode(remoteFiles.get("modified.md"))).toBe("updated text");

      const updatedState = (await stateStore.load()).state;
      expect(updatedState.lastSyncedCommitSha).toBe(result.commitSha);
      expect(updatedState.files["deleted.md"]).toBeUndefined();
      expect(updatedState.files["modified.md"]?.sha256).toBe(await sha256Hex(encodeUtf8("updated text")));
    });

    it("translates 422 non-fast-forward race on updateBranchRef into exact Fast-Forward message without mutating sync-state.json (Review Focus #4)", async () => {
      const vault = new MemoryVault({ initialFiles: { "Note.md": "edited locally" } });
      const github = new FakeGitHub({ failUpdateBranchRef422: true });
      const c1 = await github.seedCommit("main", { "Note.md": "base" });

      const stateStore = new StateStore(vault);
      const initialState: SyncState = {
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Note.md": {
            sha256: await sha256Hex(encodeUtf8("base")),
            gitBlobSha: c1.blobShas["Note.md"],
            mtime: 1,
            size: 4,
          },
        },
      };
      await stateStore.save(initialState);

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      await expect(
        engine.push(makeConfig(), { includeConfigDir: false, excludePatterns: [] }),
      ).rejects.toThrow(FAST_FORWARD_BLOCKED_MESSAGE);

      expect(github.callCounts.updateBranchRef).toBe(1);
      expect((await stateStore.load()).state).toEqual(initialState);
    });

    it("does not emit sha: null deletion for already-synced Note.md when local case-colliding note.md triggers skippedUnsafe", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "Note.md": "synced content",
          "note.md": "local case collision",
          "Other.md": "new valid note",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", { "Note.md": "synced content" });

      const noteMeta = vault.listVaultFiles().find((f) => f.path === "Note.md")!;
      const noteStateEntry = {
        sha256: await sha256Hex(encodeUtf8("synced content")),
        gitBlobSha: c1.blobShas["Note.md"],
        mtime: noteMeta.mtime,
        size: noteMeta.size,
      };
      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Note.md": noteStateEntry,
        },
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const result = await engine.push(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(result.status).toBe("pushed");
      expect(result.uploaded).toBe(1);
      expect(result.deleted).toBe(0);
      expect(result.skippedUnsafe.map((u) => u.path)).toEqual(["Note.md", "note.md"]);

      const treeCall = github.createdTreeEntries[0];
      expect(treeCall.entries.some((e) => e.sha === null)).toBe(false);
      expect(github.getHeadFiles("main").has("Note.md")).toBe(true);
      expect(github.getHeadFiles("main").has("Other.md")).toBe(true);

      const updatedState = (await stateStore.load()).state;
      expect(updatedState.files["Note.md"]).toEqual(noteStateEntry);
    });

    it("returns no-changes without sending sha: null when includeConfigDir toggles true -> false, and prunes state on next real push", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          ".obsidian/app.json": '{"theme":"obsidian"}',
          "Notas/a.md": "v1",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", {
        ".obsidian/app.json": '{"theme":"obsidian"}',
        "Notas/a.md": "v1",
      });

      const configMeta = (await vault.listConfigFiles()).find(
        (f) => f.path === ".obsidian/app.json",
      )!;
      const noteMeta = vault.listVaultFiles().find((f) => f.path === "Notas/a.md")!;
      const stateStore = new StateStore(vault);
      const initialState: SyncState = {
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          ".obsidian/app.json": {
            sha256: await sha256Hex(encodeUtf8('{"theme":"obsidian"}')),
            gitBlobSha: c1.blobShas[".obsidian/app.json"],
            mtime: configMeta.mtime,
            size: configMeta.size,
          },
          "Notas/a.md": {
            sha256: await sha256Hex(encodeUtf8("v1")),
            gitBlobSha: c1.blobShas["Notas/a.md"],
            mtime: noteMeta.mtime,
            size: noteMeta.size,
          },
        },
      };
      await stateStore.save(initialState);

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      const status = await engine.getLocalStatus({
        includeConfigDir: false,
        excludePatterns: [],
      });
      expect(status.deleted).toEqual([]);

      const noChangesPush = await engine.push(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });
      expect(noChangesPush.status).toBe("no-changes");
      expect(github.callCounts.createTree).toBe(0);
      expect(github.callCounts.createCommit).toBe(0);

      // Once a real push occurs, .obsidian/app.json must still NOT be deleted remotely,
      // and sync-state.json prunes the newly excluded entry.
      vault.setFile("Notas/a.md", "v2");
      const realPush = await engine.push(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: [],
      });
      expect(realPush.status).toBe("pushed");
      expect(realPush.uploaded).toBe(1);
      expect(realPush.deleted).toBe(0);
      expect(github.createdTreeEntries[0].entries.some((e) => e.sha === null)).toBe(false);
      expect(github.getHeadFiles("main").has(".obsidian/app.json")).toBe(true);

      const updatedState = (await stateStore.load()).state;
      expect(updatedState.files[".obsidian/app.json"]).toBeUndefined();
      expect(updatedState.files["Notas/a.md"]?.sha256).toBe(await sha256Hex(encodeUtf8("v2")));
    });

    it("does not delete Privado/nota.md remotely or list it in deleted when Privado/* is added to excludePatterns", async () => {
      const vault = new MemoryVault({
        initialFiles: {
          "Privado/nota.md": "segredo",
          "Notas/a.md": "v1",
        },
      });
      const github = new FakeGitHub();
      const c1 = await github.seedCommit("main", {
        "Privado/nota.md": "segredo",
        "Notas/a.md": "v1",
      });

      const privadoMeta = vault.listVaultFiles().find((f) => f.path === "Privado/nota.md")!;
      const noteMeta = vault.listVaultFiles().find((f) => f.path === "Notas/a.md")!;
      const stateStore = new StateStore(vault);
      await stateStore.save({
        lastSyncedCommitSha: c1.commitSha,
        lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
        files: {
          "Privado/nota.md": {
            sha256: await sha256Hex(encodeUtf8("segredo")),
            gitBlobSha: c1.blobShas["Privado/nota.md"],
            mtime: privadoMeta.mtime,
            size: privadoMeta.size,
          },
          "Notas/a.md": {
            sha256: await sha256Hex(encodeUtf8("v1")),
            gitBlobSha: c1.blobShas["Notas/a.md"],
            mtime: noteMeta.mtime,
            size: noteMeta.size,
          },
        },
      });

      const { conflicts } = makeConflictResolver();
      const engine = new SyncEngine({
        vault,
        github,
        conflicts,
        platform: makePlatform(),
      });

      vault.setFile("Notas/a.md", "v2");

      const status = await engine.getLocalStatus({
        includeConfigDir: false,
        excludePatterns: ["Privado/*"],
      });
      expect(status.deleted).toEqual([]);
      expect(status.modified).toEqual(["Notas/a.md"]);

      const pushResult = await engine.push(makeConfig(), {
        includeConfigDir: false,
        excludePatterns: ["Privado/*"],
      });
      expect(pushResult.status).toBe("pushed");
      expect(pushResult.uploaded).toBe(1);
      expect(pushResult.deleted).toBe(0);
      expect(github.createdTreeEntries[0].entries).toHaveLength(1);
      expect(github.createdTreeEntries[0].entries[0].path).toBe("Notas/a.md");
      expect(github.getHeadFiles("main").has("Privado/nota.md")).toBe(true);

      const updatedState = (await stateStore.load()).state;
      expect(updatedState.files["Privado/nota.md"]).toBeUndefined();
      expect(updatedState.files["Notas/a.md"]?.sha256).toBe(await sha256Hex(encodeUtf8("v2")));
    });
  });
});
