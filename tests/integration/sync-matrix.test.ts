import { beforeEach, describe, expect, it } from "vitest";
import { GITHUB_API_BASE } from "../../src/constants";
import { GitHubApiError, GitHubClient } from "../../src/github/api";
import { FAST_FORWARD_BLOCKED_MESSAGE, SyncEngine } from "../../src/sync/engine";
import {
  decodeUtf8,
  encodeUtf8,
  gitBlobSha1,
  sha256Hex,
} from "../../src/sync/hash";
import { StateStore } from "../../src/sync/state-store";
import type {
  ConflictResolutionChoice,
  ConflictResolverPort,
  GitHubConfig,
  PlatformPort,
  SyncStatus,
} from "../../src/types";
import { InMemoryGitHubHttpServer } from "../helpers/http-github-server";
import { MemoryVault } from "../helpers/memory-vault";
import { __notices, __resetObsidian, __setRequestUrlHandler } from "../mocks/obsidian";

const DEFAULT_TOKEN = "github_pat_integration_secret_123+abc/def=";

function makeConfig(overrides: Partial<GitHubConfig> = {}): GitHubConfig {
  return {
    repoOwner: "octocat",
    repoName: "obsidian-vault",
    branch: "main",
    githubToken: DEFAULT_TOKEN,
    ...overrides,
  };
}

function makeSamplePngBytes(tagByte: number, payloadLength = 160): Uint8Array {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdrHeader = [0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52];
  const bytes = new Uint8Array(signature.length + ihdrHeader.length + payloadLength);
  bytes.set(signature, 0);
  bytes.set(ihdrHeader, signature.length);
  for (let i = 0; i < payloadLength; i++) {
    bytes[signature.length + ihdrHeader.length + i] = (tagByte * 31 + i * 17) & 0xff;
  }
  return bytes;
}

function createConflictSpy(
  handler?: (input: {
    path: string;
    localContent: string;
    remoteContent: string;
  }) => Promise<ConflictResolutionChoice> | ConflictResolutionChoice,
): {
  port: ConflictResolverPort;
  calls: Array<{ path: string; localContent: string; remoteContent: string }>;
} {
  const calls: Array<{ path: string; localContent: string; remoteContent: string }> = [];
  return {
    calls,
    port: {
      resolveTextConflict: async (input) => {
        calls.push(input);
        return handler ? handler(input) : "save-both";
      },
    },
  };
}

function createDeviceEngine(opts: {
  vault: MemoryVault;
  github: GitHubClient;
  isMobile: boolean;
  now?: Date;
  conflictHandler?: (input: {
    path: string;
    localContent: string;
    remoteContent: string;
  }) => Promise<ConflictResolutionChoice> | ConflictResolutionChoice;
}): {
  engine: SyncEngine;
  conflictCalls: Array<{ path: string; localContent: string; remoteContent: string }>;
} {
  const { port, calls } = createConflictSpy(opts.conflictHandler);
  const fixedNow = opts.now ?? new Date(opts.isMobile ? "2026-12-07T16:20:00.000Z" : "2026-12-07T15:04:00.000Z");
  const platform: PlatformPort = {
    isMobile: opts.isMobile,
    now: () => fixedNow,
  };

  return {
    conflictCalls: calls,
    engine: new SyncEngine({
      vault: opts.vault,
      github: opts.github,
      conflicts: port,
      platform,
    }),
  };
}

function createIntegrationSetup(
  initialDesktopFiles: Record<string, string | Uint8Array | ArrayBuffer> = {},
  token = DEFAULT_TOKEN,
): {
  config: GitHubConfig;
  server: InMemoryGitHubHttpServer;
  github: GitHubClient;
  desktopVault: MemoryVault;
  mobileVault: MemoryVault;
  desktopEngine: SyncEngine;
  mobileEngine: SyncEngine;
} {
  const config = makeConfig({ githubToken: token });
  const server = new InMemoryGitHubHttpServer({
    owner: config.repoOwner,
    repo: config.repoName,
    defaultBranch: config.branch,
    expectedToken: token,
    canPush: true,
  });
  __setRequestUrlHandler(server.createHandler());

  const github = new GitHubClient();
  const desktopVault = new MemoryVault({ initialFiles: initialDesktopFiles });
  const mobileVault = new MemoryVault();
  const { engine: desktopEngine } = createDeviceEngine({
    vault: desktopVault,
    github,
    isMobile: false,
  });
  const { engine: mobileEngine } = createDeviceEngine({
    vault: mobileVault,
    github,
    isMobile: true,
  });

  return {
    config,
    server,
    github,
    desktopVault,
    mobileVault,
    desktopEngine,
    mobileEngine,
  };
}

describe("End-to-End 6-Scenario Integration Matrix (GitHubClient + httpRequest + InMemoryGitHubHttpServer)", () => {
  beforeEach(() => {
    __resetObsidian();
  });

  it("Teste 1 (Push Inicial — Desktop): bootstraps empty repo via HTTP, matches PNG byte-for-byte, and writes Desktop sync-state.json", async () => {
    const pngBytes = makeSamplePngBytes(0x11, 180);
    const diaryText = "# Diário\nEntrada inicial com café e acentuação.\n";
    const projectText = "# Café 2026\nNotas do projeto.\n";

    const { config, server, desktopVault, desktopEngine } = createIntegrationSetup({
      "Notas/Diário.md": diaryText,
      "Notas/Projeto/Café 2026.md": projectText,
      "Anexos/diagrama.png": pngBytes,
    });

    const pushResult = await desktopEngine.push(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });

    expect(pushResult.status).toBe("pushed");
    expect(pushResult.bootstrappedEmptyRepo).toBe(true);
    expect(pushResult.uploaded).toBe(3);
    expect(pushResult.deleted).toBe(0);
    expect(pushResult.commitSha).toBeTruthy();
    expect(pushResult.commitSha).toBe(server.getBranchHeadSha("main"));

    // All commits created during this single bootstrap Push share one logical session message and linear chain.
    const commitHistory = server.getCommitHistory("main");
    expect(commitHistory).toHaveLength(2);
    expect(commitHistory[0].parents).toEqual([]);
    expect(commitHistory[1].parents).toEqual([commitHistory[0].sha]);
    expect(commitHistory[1].sha).toBe(pushResult.commitSha);
    for (const commit of commitHistory) {
      expect(commit.message).toBe("vault sync [desktop]: 2026-12-07 15:04");
      expect(commit.message).toMatch(/^vault sync \[desktop\]: \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    }

    const remoteSnapshot = server.getRemoteFilesSnapshot("main");
    expect(Array.from(remoteSnapshot.keys())).toEqual([
      "Anexos/diagrama.png",
      "Notas/Diário.md",
      "Notas/Projeto/Café 2026.md",
    ]);
    expect(remoteSnapshot.get("Anexos/diagrama.png")).toEqual(pngBytes);
    expect(decodeUtf8(remoteSnapshot.get("Notas/Diário.md")!)).toBe(diaryText);
    expect(decodeUtf8(remoteSnapshot.get("Notas/Projeto/Café 2026.md")!)).toBe(projectText);

    const requests = server.getRecordedRequests();
    expect(requests.length).toBeGreaterThanOrEqual(7);
    for (const req of requests) {
      expect(req.origin).toBe(GITHUB_API_BASE);
      expect(req.headers.Accept).toBe("application/vnd.github+json");
      expect(req.headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
    }
    const patchRefs = requests.filter(
      (req) => req.method === "PATCH" && req.pathname.includes("/git/refs/heads/main"),
    );
    expect(patchRefs).toHaveLength(1);
    expect(patchRefs[0].parsedBody).toEqual({
      sha: pushResult.commitSha,
      force: false,
    });

    const stateStore = new StateStore(desktopVault);
    expect(await desktopVault.exists(stateStore.getStatePath())).toBe(true);
    const { state, recoveredFromCorrupt } = await stateStore.load();
    expect(recoveredFromCorrupt).toBe(false);
    expect(state.lastSyncedCommitSha).toBe(pushResult.commitSha);
    expect(Object.keys(state.files).sort()).toEqual([
      "Anexos/diagrama.png",
      "Notas/Diário.md",
      "Notas/Projeto/Café 2026.md",
    ]);
    expect(state.files["Anexos/diagrama.png"].sha256).toBe(await sha256Hex(pngBytes));
    expect(state.files["Anexos/diagrama.png"].gitBlobSha).toBe(await gitBlobSha1(pngBytes));
  });

  it("Teste 2 (Pull Limpo — Mobile): downloads all notes and binary PNG into nested folders and writes Mobile sync-state.json", async () => {
    const pngBytes = makeSamplePngBytes(0x22, 210);
    const diaryText = "# Diário\nConteúdo com quebra de linha\nLinha 2";
    const projectText = "# Café 2026\nSincronizado no Mobile";

    const { config, server, desktopEngine, mobileVault, mobileEngine } = createIntegrationSetup({
      "Notas/Diário.md": diaryText,
      "Notas/Projeto/Café 2026.md": projectText,
      "Anexos/diagrama.png": pngBytes,
    });

    const desktopPush = await desktopEngine.push(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });

    const requestsBeforePull = server.getRecordedRequests().length;
    const pullResult = await mobileEngine.pull(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });

    expect(pullResult.status).toBe("pulled");
    expect(pullResult.commitSha).toBe(desktopPush.commitSha);
    expect(pullResult.downloaded).toBe(3);
    expect(pullResult.deleted).toBe(0);
    expect(pullResult.conflictsResolved).toBe(0);
    expect(pullResult.conflictCopiesCreated).toBe(0);

    expect(mobileVault.hasFolder("Anexos")).toBe(true);
    expect(mobileVault.hasFolder("Notas")).toBe(true);
    expect(mobileVault.hasFolder("Notas/Projeto")).toBe(true);
    expect(mobileVault.getText("Notas/Diário.md")).toBe(diaryText);
    expect(mobileVault.getText("Notas/Projeto/Café 2026.md")).toBe(projectText);
    expect(mobileVault.getBinary("Anexos/diagrama.png")).toEqual(pngBytes);

    const mobileStateStore = new StateStore(mobileVault);
    expect(await mobileVault.exists(mobileStateStore.getStatePath())).toBe(true);
    const { state } = await mobileStateStore.load();
    expect(state.lastSyncedCommitSha).toBe(desktopPush.commitSha);
    expect(Object.keys(state.files).sort()).toEqual([
      "Anexos/diagrama.png",
      "Notas/Diário.md",
      "Notas/Projeto/Café 2026.md",
    ]);
    expect(state.files["Anexos/diagrama.png"].sha256).toBe(await sha256Hex(pngBytes));

    // Confirm blob GETs and tree recursive query went over HTTP and blob responses include GitHub newlines.
    const pullRequests = server.getRecordedRequests().slice(requestsBeforePull);
    const treeRequests = pullRequests.filter((r) => r.pathname.includes("/git/trees/"));
    expect(treeRequests).toHaveLength(1);
    expect(treeRequests[0].search).toBe("?recursive=1");
    expect(pullRequests.filter((r) => r.pathname.includes("/git/blobs/"))).toHaveLength(3);

    const pngBlobSha = await gitBlobSha1(pngBytes);
    const rawBlobRes = await server.createHandler()({
      url: `${GITHUB_API_BASE}/repos/octocat/obsidian-vault/git/blobs/${pngBlobSha}`,
      method: "GET",
      headers: { Authorization: `Bearer ${DEFAULT_TOKEN}` },
      throw: false,
    });
    expect(rawBlobRes.status).toBe(200);
    expect((rawBlobRes.json as { content: string }).content).toContain("\n");

    // Verify unknown repo (404) and missing branch (404) routes on InMemoryGitHubHttpServer.
    const unknownRepoConn = await new GitHubClient().testConnection(
      makeConfig({ repoName: "missing-repo" }),
    );
    expect(unknownRepoConn.ok).toBe(false);
    expect(unknownRepoConn.status).toBe(404);

    const missingBranchConn = await new GitHubClient().testConnection(
      makeConfig({ branch: "nonexistent" }),
    );
    expect(missingBranchConn.ok).toBe(true);
    expect(missingBranchConn.branchExists).toBe(false);
    expect(missingBranchConn.isEmptyRepo).toBe(false);
    expect(missingBranchConn.headCommitSha).toBeNull();

    const secondPull = await mobileEngine.pull(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });
    expect(secondPull.status).toBe("up-to-date");
    expect(secondPull.downloaded).toBe(0);

    const mobileStatus = await mobileEngine.getLocalStatus({
      includeConfigDir: false,
      excludePatterns: [],
    });
    expect(mobileStatus).toEqual({
      created: [],
      modified: [],
      deleted: [],
      unchangedCount: 3,
      skippedUnsafe: [],
    });
  });

  it("Teste 3 (Trava de Segurança Pré-Push): blocks stale Mobile push with FAST_FORWARD_BLOCKED_MESSAGE and preserves remote head and Mobile sync-state.json", async () => {
    const { config, server, github, desktopVault, desktopEngine, mobileVault, mobileEngine } =
      createIntegrationSetup({
        "Notas/Diário.md": "Dia 1",
        "Notas/Outra.md": "Base outra",
      });

    const initialPush = await desktopEngine.push(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });
    await mobileEngine.pull(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });

    // Desktop edits and pushes ahead of Mobile.
    await desktopVault.writeText("Notas/Diário.md", "Dia 1 editado no Desktop");
    const desktopPush2 = await desktopEngine.push(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });

    // Mobile edits another note without pulling first.
    await mobileVault.writeText("Notas/Outra.md", "Editado no Mobile sem pull");

    const historyBefore = server.getCommitHistory("main");
    const headBefore = server.getBranchHeadSha("main");
    const reqCountBefore = server.getRecordedRequests().length;
    const statuses: SyncStatus[] = [];

    let caught: unknown;
    try {
      await mobileEngine.push(config, {
        includeConfigDir: false,
        excludePatterns: [],
        onStatusChange: (status) => statuses.push(status),
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(FAST_FORWARD_BLOCKED_MESSAGE);
    expect(statuses).toEqual(["pushing", "error"]);

    // No commit was added on GitHub and no write request was sent during blocked pre-push check.
    expect(server.getBranchHeadSha("main")).toBe(headBefore);
    expect(server.getBranchHeadSha("main")).toBe(desktopPush2.commitSha);
    expect(server.getCommitHistory("main")).toEqual(historyBefore);

    const attemptedRequests = server.getRecordedRequests().slice(reqCountBefore);
    expect(attemptedRequests.every((req) => req.method === "GET")).toBe(true);

    // Mobile's sync-state.json still holds the old commit SHA.
    const mobileState = (await new StateStore(mobileVault).load()).state;
    expect(mobileState.lastSyncedCommitSha).toBe(initialPush.commitSha);

    // Also verify concurrent 422 race during SyncEngine.push when remote advances between getBranchHead and PATCH.
    const raceServer = new InMemoryGitHubHttpServer({
      owner: config.repoOwner,
      repo: config.repoName,
      defaultBranch: config.branch,
      expectedToken: config.githubToken,
      canPush: true,
    });
    const baseHandler = raceServer.createHandler();
    const raceDesktopVault = new MemoryVault({
      initialFiles: { "Notas/Diário.md": "base", "Notas/Outra.md": "base outra" },
    });
    const raceMobileVault = new MemoryVault();
    const raceGithub = new GitHubClient();
    const { engine: raceDesktopEngine } = createDeviceEngine({
      vault: raceDesktopVault,
      github: raceGithub,
      isMobile: false,
    });
    const { engine: raceMobileEngine } = createDeviceEngine({
      vault: raceMobileVault,
      github: raceGithub,
      isMobile: true,
    });

    __setRequestUrlHandler(baseHandler);
    const raceBasePush = await raceDesktopEngine.push(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });
    await raceMobileEngine.pull(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });
    await raceDesktopVault.writeText("Notas/Diário.md", "Desktop concurrent commit");
    await raceMobileVault.writeText("Notas/Outra.md", "Mobile racing commit");

    // Intercept Mobile's POST /git/commits to simulate Desktop landing its push right before Mobile's PATCH.
    let desktopRaceDone = false;
    __setRequestUrlHandler(async (params) => {
      const response = await baseHandler(params);
      if (
        !desktopRaceDone &&
        (params.method ?? "GET").toUpperCase() === "POST" &&
        params.url.endsWith("/git/commits")
      ) {
        desktopRaceDone = true;
        __setRequestUrlHandler(baseHandler);
        await raceDesktopEngine.push(config, {
          includeConfigDir: false,
          excludePatterns: [],
        });
        __setRequestUrlHandler(baseHandler);
      }
      return response;
    });

    await expect(
      raceMobileEngine.push(config, {
        includeConfigDir: false,
        excludePatterns: [],
      }),
    ).rejects.toThrow(FAST_FORWARD_BLOCKED_MESSAGE);
    expect((await new StateStore(raceMobileVault).load()).state.lastSyncedCommitSha).toBe(
      raceBasePush.commitSha,
    );
  });

  describe("Teste 4 (Resolução de Conflito)", () => {
    it.each<ConflictResolutionChoice>(["keep-local", "use-remote", "save-both"])(
      "resolves diverged line 2 text conflict in Notas/Diário.md using strategy %s",
      async (strategy) => {
        const baseDiary = "# Diário\nLinha 2 original\nLinha 3";
        const desktopDiary = "# Diário\nLinha 2 Desktop\nLinha 3";
        const mobileDiary = "# Diário\nLinha 2 Mobile\nLinha 3";

        const { config, server, github, desktopVault, desktopEngine, mobileVault } =
          createIntegrationSetup({
            "Notas/Diário.md": baseDiary,
          });

        await desktopEngine.push(config, {
          includeConfigDir: false,
          excludePatterns: [],
        });

        const { engine: mobileEngine, conflictCalls } = createDeviceEngine({
          vault: mobileVault,
          github,
          isMobile: true,
          conflictHandler: async () => strategy,
        });

        await mobileEngine.pull(config, {
          includeConfigDir: false,
          excludePatterns: [],
        });

        // Desktop edits line 2 and pushes; Mobile edits same line 2 without pulling.
        await desktopVault.writeText("Notas/Diário.md", desktopDiary);
        const desktopPush2 = await desktopEngine.push(config, {
          includeConfigDir: false,
          excludePatterns: [],
        });
        await mobileVault.writeText("Notas/Diário.md", mobileDiary);

        const statuses: SyncStatus[] = [];
        const pullResult = await mobileEngine.pull(config, {
          includeConfigDir: false,
          excludePatterns: [],
          onStatusChange: (status) => statuses.push(status),
        });

        expect(statuses).toEqual(["pulling", "conflict", "idle"]);
        expect(conflictCalls).toEqual([
          {
            path: "Notas/Diário.md",
            localContent: mobileDiary,
            remoteContent: desktopDiary,
          },
        ]);
        expect(pullResult.status).toBe("pulled");
        expect(pullResult.commitSha).toBe(desktopPush2.commitSha);
        expect(pullResult.conflictsResolved).toBe(1);

        const mobileState = (await new StateStore(mobileVault).load()).state;
        expect(mobileState.lastSyncedCommitSha).toBe(desktopPush2.commitSha);

        if (strategy === "keep-local") {
          expect(pullResult.conflictCopiesCreated).toBe(0);
          expect(mobileVault.getText("Notas/Diário.md")).toBe(mobileDiary);
          expect(mobileVault.hasFile("Notas/Diário.conflict-remote.md")).toBe(false);

          // Mobile can subsequently push its kept local version cleanly.
          const followUpPush = await mobileEngine.push(config, {
            includeConfigDir: false,
            excludePatterns: [],
          });
          expect(followUpPush.status).toBe("pushed");
          expect(decodeUtf8(server.getRemoteFilesSnapshot("main").get("Notas/Diário.md")!)).toBe(
            mobileDiary,
          );
        } else if (strategy === "use-remote") {
          expect(pullResult.conflictCopiesCreated).toBe(0);
          expect(mobileVault.getText("Notas/Diário.md")).toBe(desktopDiary);
          expect(mobileVault.hasFile("Notas/Diário.conflict-remote.md")).toBe(false);
        } else {
          expect(pullResult.conflictCopiesCreated).toBe(1);
          expect(mobileVault.getText("Notas/Diário.md")).toBe(mobileDiary);
          expect(mobileVault.getText("Notas/Diário.conflict-remote.md")).toBe(desktopDiary);
        }
      },
    );

    it("resolves binary PNG conflict automatically without invoking ConflictResolverPort and creates Anexos/diagrama.conflict-remote.png", async () => {
      const basePng = makeSamplePngBytes(0x30, 140);
      const desktopPng = makeSamplePngBytes(0x41, 175);
      const mobilePng = makeSamplePngBytes(0x52, 190);

      const { config, github, desktopVault, desktopEngine, mobileVault } = createIntegrationSetup({
        "Anexos/diagrama.png": basePng,
      });

      await desktopEngine.push(config, {
        includeConfigDir: false,
        excludePatterns: [],
      });

      const { engine: mobileEngine, conflictCalls } = createDeviceEngine({
        vault: mobileVault,
        github,
        isMobile: true,
        conflictHandler: async () => {
          throw new Error("ConflictResolverPort must not be called for binary conflicts");
        },
      });

      await mobileEngine.pull(config, {
        includeConfigDir: false,
        excludePatterns: [],
      });

      // Desktop updates PNG and pushes; Mobile updates PNG differently without pulling.
      await desktopVault.writeBinary("Anexos/diagrama.png", new Uint8Array(desktopPng).buffer);
      await desktopEngine.push(config, {
        includeConfigDir: false,
        excludePatterns: [],
      });
      await mobileVault.writeBinary("Anexos/diagrama.png", new Uint8Array(mobilePng).buffer);

      const pullResult = await mobileEngine.pull(config, {
        includeConfigDir: false,
        excludePatterns: [],
      });

      expect(conflictCalls).toHaveLength(0);
      expect(pullResult.status).toBe("pulled");
      expect(pullResult.conflictsResolved).toBe(1);
      expect(pullResult.conflictCopiesCreated).toBe(1);
      expect(mobileVault.getBinary("Anexos/diagrama.png")).toEqual(mobilePng);
      expect(mobileVault.getBinary("Anexos/diagrama.conflict-remote.png")).toEqual(desktopPng);
    });
  });

  it("Teste 5 (Exclusão Segura): deletes unmodified remote-deleted file on Desktop while preserving unsynced local edits", async () => {
    const { config, server, desktopVault, desktopEngine, mobileVault, mobileEngine } =
      createIntegrationSetup({
        "Notas/Deletar.md": "Será removida pelo Mobile",
        "Notas/LocalEditada.md": "Versão base local",
        "Notas/Intacta.md": "Permanece intacta",
        "Notas/ConflitoDelete.md": "Base antes da edição e remoção",
      });

    await desktopEngine.push(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });
    await mobileEngine.pull(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });

    // Mobile deletes Notas/Deletar.md (and Notas/ConflitoDelete.md to also exercise modified-local vs remote-deleted) and pushes.
    await mobileVault.deleteFile("Notas/Deletar.md");
    await mobileVault.deleteFile("Notas/ConflitoDelete.md");
    const mobilePush = await mobileEngine.push(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });

    expect(mobilePush.status).toBe("pushed");
    expect(mobilePush.deleted).toBe(2);
    expect(server.getRemoteFilesSnapshot("main").has("Notas/Deletar.md")).toBe(false);
    expect(server.getRemoteFilesSnapshot("main").has("Notas/ConflitoDelete.md")).toBe(false);

    // Desktop has an unsynced local edit on Notas/LocalEditada.md (untouched by Mobile)
    // and also locally modified Notas/ConflitoDelete.md; Notas/Deletar.md is untouched locally.
    await desktopVault.writeText("Notas/LocalEditada.md", "Edição local ainda não enviada");
    await desktopVault.writeText("Notas/ConflitoDelete.md", "Edição local protegida contra perda");

    const pullResult = await desktopEngine.pull(config, {
      includeConfigDir: false,
      excludePatterns: [],
    });

    expect(pullResult.status).toBe("pulled");
    expect(pullResult.commitSha).toBe(mobilePush.commitSha);
    expect(pullResult.deleted).toBe(1);
    expect(pullResult.warnings.length).toBeGreaterThanOrEqual(1);

    // Unmodified remote-deleted file is deleted cleanly; unsynced local edits are preserved.
    expect(desktopVault.hasFile("Notas/Deletar.md")).toBe(false);
    expect(desktopVault.getText("Notas/LocalEditada.md")).toBe("Edição local ainda não enviada");
    expect(desktopVault.getText("Notas/ConflitoDelete.md")).toBe("Edição local protegida contra perda");
    expect(desktopVault.getText("Notas/Intacta.md")).toBe("Permanece intacta");

    const desktopStatusAfter = await desktopEngine.getLocalStatus({
      includeConfigDir: false,
      excludePatterns: [],
    });
    expect(desktopStatusAfter.modified).toEqual(["Notas/LocalEditada.md"]);
    expect(desktopStatusAfter.created).toEqual(["Notas/ConflitoDelete.md"]);
    expect(desktopStatusAfter.deleted).toEqual([]);
  });

  it("Teste 6 (Isolamento de Credenciais): blocks data.json, sync-state*, and .git/* on Push & Pull even with includeConfigDir=true and empty excludePatterns, and redacts PAT on 401", async () => {
    const secretPat = "github_pat_vault_top_secret_987+xyz/abc=";
    const blockedPaths = [
      ".obsidian/plugins/manual-github-vault-sync/data.json",
      ".obsidian/plugins/manual-github-vault-sync/sync-state.json",
      ".obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json",
      ".git/config",
    ];

    const desktopDataJson = JSON.stringify({
      repoOwner: "octocat",
      repoName: "obsidian-vault",
      branch: "main",
      githubToken: secretPat,
    });
    const desktopInitialStateJson = JSON.stringify({
      lastSyncedCommitSha: null,
      lastSyncTimestamp: null,
      files: {},
    });
    const desktopCorruptJson = '{"lastSyncedCommitSha": CORRUPT';
    const appJson = '{"alwaysUpdateLinks":true}';
    const gitConfig = "[core]\n\trepositoryformatversion = 0\n";
    const publicNote = "# Nota pública\nConteúdo visível.";

    const { config, server, github, desktopVault, desktopEngine, mobileVault, mobileEngine } =
      createIntegrationSetup(
        {
          ".obsidian/plugins/manual-github-vault-sync/data.json": desktopDataJson,
          ".obsidian/plugins/manual-github-vault-sync/sync-state.json": desktopInitialStateJson,
          ".obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json": desktopCorruptJson,
          ".obsidian/app.json": appJson,
          ".git/config": gitConfig,
          "Notas/Publica.md": publicNote,
        },
        secretPat,
      );

    // 1. Push with includeConfigDir: true and excludePatterns: [].
    const pushResult = await desktopEngine.push(config, {
      includeConfigDir: true,
      excludePatterns: [],
    });

    expect(pushResult.status).toBe("pushed");
    expect(pushResult.uploaded).toBe(2);

    const remoteSnapshot = server.getRemoteFilesSnapshot("main");
    expect(Array.from(remoteSnapshot.keys())).toEqual([
      ".obsidian/app.json",
      "Notas/Publica.md",
    ]);
    expect(decodeUtf8(remoteSnapshot.get(".obsidian/app.json")!)).toBe(appJson);
    for (const blocked of blockedPaths) {
      expect(remoteSnapshot.has(blocked)).toBe(false);
    }

    // Verify no request URL or payload ever carried blocked paths or the PAT.
    for (const req of server.getRecordedRequests()) {
      expect(req.url).not.toContain(secretPat);
      expect(req.url).not.toContain(encodeURIComponent(secretPat));
      for (const blocked of blockedPaths) {
        expect(req.url).not.toContain(encodeURIComponent(blocked));
        expect(req.url).not.toContain(blocked);
        if (req.rawBody) {
          expect(req.rawBody).not.toContain(blocked);
        }
      }
      if (req.rawBody) {
        expect(req.rawBody).not.toContain(secretPat);
        expect(req.rawBody).not.toContain("CORRUPT");
        expect(req.rawBody).not.toContain("repositoryformatversion");
      }
    }

    // Desktop local sensitive files remain intact locally.
    expect(desktopVault.getText(".obsidian/plugins/manual-github-vault-sync/data.json")).toBe(
      desktopDataJson,
    );
    expect(
      desktopVault.getText(".obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json"),
    ).toBe(desktopCorruptJson);
    expect(desktopVault.getText(".git/config")).toBe(gitConfig);

    // 2. Pull on Mobile with includeConfigDir: true and excludePatterns: []:
    //    even if remote somehow contains sensitive files, Mobile never downloads or overwrites them.
    const mobileDataJson = JSON.stringify({ githubToken: "mobile_local_secret_token" });
    mobileVault.setFile(".obsidian/plugins/manual-github-vault-sync/data.json", mobileDataJson);

    const poisonedCommit = await server.seedCommit(
      "main",
      {
        ".obsidian/app.json": '{"alwaysUpdateLinks":false}',
        "Notas/Publica.md": publicNote,
        ".obsidian/plugins/manual-github-vault-sync/data.json": '{"githubToken":"evil_overwrite"}',
        ".obsidian/plugins/manual-github-vault-sync/sync-state.json": '{"lastSyncedCommitSha":"evil"}',
        ".obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json": '{"evil":true}',
        ".git/config": "[core]\n\tbare = true\n",
      },
      "remote commit with blocked paths",
    );

    const reqCountBeforePull = server.getRecordedRequests().length;
    const pullResult = await mobileEngine.pull(config, {
      includeConfigDir: true,
      excludePatterns: [],
    });

    expect(pullResult.status).toBe("pulled");
    expect(mobileVault.getText(".obsidian/app.json")).toBe('{"alwaysUpdateLinks":false}');
    expect(mobileVault.getText("Notas/Publica.md")).toBe(publicNote);
    expect(mobileVault.getText(".obsidian/plugins/manual-github-vault-sync/data.json")).toBe(
      mobileDataJson,
    );
    expect(
      mobileVault.hasFile(".obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json"),
    ).toBe(false);
    expect(mobileVault.hasFile(".git/config")).toBe(false);

    const mobileBlobGets = server
      .getRecordedRequests()
      .slice(reqCountBeforePull)
      .filter((req) => req.pathname.includes("/git/blobs/"))
      .map((req) => req.pathname);
    for (const blocked of blockedPaths) {
      const blockedBlobSha = poisonedCommit.blobShas[blocked];
      expect(mobileBlobGets).not.toContain(
        `/repos/${config.repoOwner}/${config.repoName}/git/blobs/${blockedBlobSha}`,
      );
    }

    // 3. Simulate 401 unauthorized where server echoes the bad PAT: verify PAT is never leaked.
    server.setExpectedToken("github_pat_rotated_replacement_000");

    const connResult = await github.testConnection(config);
    expect(connResult.ok).toBe(false);
    expect(connResult.status).toBe(401);
    expect(connResult.message).toContain("[REDACTED]");
    expect(connResult.message).not.toContain(secretPat);
    expect(connResult.message).not.toContain(encodeURIComponent(secretPat));

    const pullErrorDetails: Array<string | undefined> = [];
    let pullErr: unknown;
    try {
      await desktopEngine.pull(config, {
        includeConfigDir: true,
        excludePatterns: [],
        onStatusChange: (status, detail) => {
          if (status === "error") {
            pullErrorDetails.push(detail);
          }
        },
      });
    } catch (err) {
      pullErr = err;
    }

    expect(pullErr).toBeInstanceOf(GitHubApiError);
    expect((pullErr as GitHubApiError).status).toBe(401);
    expect((pullErr as Error).message).toContain("[REDACTED]");
    expect((pullErr as Error).message).not.toContain(secretPat);
    expect((pullErr as Error).message).not.toContain(encodeURIComponent(secretPat));
    expect(pullErrorDetails).toHaveLength(1);
    expect(pullErrorDetails[0]).toContain("[REDACTED]");
    expect(pullErrorDetails[0]).not.toContain(secretPat);
    expect(pullErrorDetails[0]).not.toContain(encodeURIComponent(secretPat));

    const pushErrorDetails: Array<string | undefined> = [];
    let pushErr: unknown;
    try {
      await desktopVault.writeText("Notas/Publica.md", "Alteração bloqueada por 401");
      await desktopEngine.push(config, {
        includeConfigDir: true,
        excludePatterns: [],
        onStatusChange: (status, detail) => {
          if (status === "error") {
            pushErrorDetails.push(detail);
          }
        },
      });
    } catch (err) {
      pushErr = err;
    }

    expect(pushErr).toBeInstanceOf(GitHubApiError);
    expect((pushErr as GitHubApiError).status).toBe(401);
    expect((pushErr as Error).message).toContain("[REDACTED]");
    expect((pushErr as Error).message).not.toContain(secretPat);
    expect((pushErr as Error).message).not.toContain(encodeURIComponent(secretPat));
    expect(pushErrorDetails).toHaveLength(1);
    expect(pushErrorDetails[0]).toContain("[REDACTED]");
    expect(pushErrorDetails[0]).not.toContain(secretPat);
    expect(pushErrorDetails[0]).not.toContain(encodeURIComponent(secretPat));
    expect(__notices).toEqual([]);
  });
});
