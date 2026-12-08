import type { App, DataAdapter, PluginManifest, TFile } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_ID, PLUGIN_NAME } from "../src/constants";
import ManualGitHubVaultSyncPlugin, { ObsidianVaultAdapter } from "../src/main";
import { encodeUtf8 } from "../src/sync/hash";
import { DEFAULT_SETTINGS, type LocalStatusSummary, type SyncStatus } from "../src/types";
import { ManualGitHubSyncSettingTab } from "../src/ui/settings-tab";
import { StatusBarItem } from "../src/ui/status-bar";
import { LocalStatusModal } from "../src/ui/status-modal";
import {
  App as MockApp,
  Modal,
  MockElement,
  Plugin as MockPlugin,
  Setting,
  __notices,
  __resetObsidian,
  __setRequestUrlHandler,
} from "./mocks/obsidian";

interface FakeAdapterFile {
  bytes: Uint8Array;
  mtime: number;
  size: number;
}

class FakeObsidianDataAdapter {
  readonly files = new Map<string, FakeAdapterFile>();
  readonly folders = new Set<string>();
  readonly mkdirCalls: string[] = [];
  readonly writeBinaryCalls: string[] = [];
  readonly writeTextCalls: string[] = [];
  readonly listCalls: string[] = [];
  readonly statCalls: string[] = [];
  readonly removeCalls: string[] = [];

  seedFolder(path: string): void {
    if (path) {
      this.folders.add(path);
    }
  }

  seedFile(path: string, content: string | Uint8Array, mtime = 1_700_000_000_000): void {
    const bytes = typeof content === "string" ? encodeUtf8(content) : new Uint8Array(content);
    const segments = path.split("/");
    for (let i = 1; i < segments.length; i++) {
      this.seedFolder(segments.slice(0, i).join("/"));
    }
    this.files.set(path, { bytes, mtime, size: bytes.byteLength });
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path) || this.folders.has(path);
  }

  async mkdir(path: string): Promise<void> {
    this.mkdirCalls.push(path);
    this.folders.add(path);
  }

  async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    this.writeBinaryCalls.push(path);
    const bytes = new Uint8Array(data);
    this.files.set(path, { bytes, mtime: Date.now(), size: bytes.byteLength });
  }

  async write(path: string, data: string): Promise<void> {
    this.writeTextCalls.push(path);
    const bytes = encodeUtf8(data);
    this.files.set(path, { bytes, mtime: Date.now(), size: bytes.byteLength });
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const entry = this.files.get(path);
    if (!entry) throw new Error(`File not found: ${path}`);
    return entry.bytes.slice().buffer;
  }

  async read(path: string): Promise<string> {
    const entry = this.files.get(path);
    if (!entry) throw new Error(`File not found: ${path}`);
    return new TextDecoder().decode(entry.bytes);
  }

  async remove(path: string): Promise<void> {
    this.removeCalls.push(path);
    this.files.delete(path);
  }

  async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
    this.listCalls.push(dir);
    const prefix = dir ? `${dir}/` : "";
    const directFiles: string[] = [];
    const directFolders: string[] = [];

    for (const filePath of this.files.keys()) {
      if (dir && !filePath.startsWith(prefix)) continue;
      const rest = dir ? filePath.slice(prefix.length) : filePath;
      if (rest && !rest.includes("/")) {
        directFiles.push(filePath);
      }
    }

    for (const folderPath of this.folders) {
      if (folderPath === dir) continue;
      if (dir && !folderPath.startsWith(prefix)) continue;
      const rest = dir ? folderPath.slice(prefix.length) : folderPath;
      if (rest && !rest.includes("/")) {
        directFolders.push(folderPath);
      }
    }

    return {
      files: directFiles.sort(),
      folders: directFolders.sort(),
    };
  }

  async stat(path: string): Promise<{ type: "file" | "folder"; ctime: number; mtime: number; size: number } | null> {
    this.statCalls.push(path);
    const file = this.files.get(path);
    if (file) {
      return { type: "file", ctime: file.mtime, mtime: file.mtime, size: file.size };
    }
    if (this.folders.has(path)) {
      return { type: "folder", ctime: 0, mtime: 0, size: 0 };
    }
    return null;
  }
}

function createMockApp(options?: {
  configDir?: string;
  vaultFiles?: Array<{ path: string; mtime: number; size: number }>;
  adapter?: FakeObsidianDataAdapter;
}): {
  app: App;
  adapter: FakeObsidianDataAdapter;
  vaultOnSpy: ReturnType<typeof vi.fn>;
  onLayoutReadySpy: ReturnType<typeof vi.fn>;
} {
  const adapter = options?.adapter ?? new FakeObsidianDataAdapter();
  const vaultOnSpy = vi.fn();
  const onLayoutReadySpy = vi.fn();
  const files: TFile[] = (options?.vaultFiles ?? []).map(
    (item) =>
      ({
        path: item.path,
        stat: { ctime: item.mtime, mtime: item.mtime, size: item.size },
        basename: item.path,
        extension: "md",
      }) as unknown as TFile,
  );

  const mockApp = new MockApp();
  mockApp.vault.configDir = options?.configDir ?? ".obsidian";
  mockApp.vault.adapter = adapter as unknown as DataAdapter;
  mockApp.vault.getFiles = () => files;
  (mockApp.vault as unknown as { on: ReturnType<typeof vi.fn> }).on = vaultOnSpy;
  mockApp.workspace.onLayoutReady = onLayoutReadySpy;

  return {
    app: mockApp as unknown as App,
    adapter,
    vaultOnSpy,
    onLayoutReadySpy,
  };
}

function createManifest(): PluginManifest {
  return {
    id: PLUGIN_ID,
    name: PLUGIN_NAME,
    version: "1.0.0",
    minAppVersion: "1.5.0",
    description: "Manual GitHub Vault Sync",
    author: "LLuKe",
    isDesktopOnly: false,
  };
}

describe("ObsidianVaultAdapter", () => {
  beforeEach(() => {
    __resetObsidian();
  });

  it("auto-creates nested parent directories before writeBinary and writeText", async () => {
    const { app, adapter } = createMockApp();
    adapter.seedFolder("Notas");
    const vaultAdapter = new ObsidianVaultAdapter(app);

    const payload = new Uint8Array([1, 2, 3, 4]).buffer;
    await vaultAdapter.writeBinary("/Notas/Projeto/Sub/diagrama.png", payload);

    expect(adapter.mkdirCalls).toEqual(["Notas/Projeto", "Notas/Projeto/Sub"]);
    expect(adapter.writeBinaryCalls).toEqual(["Notas/Projeto/Sub/diagrama.png"]);
    expect(await vaultAdapter.exists("Notas/Projeto/Sub/diagrama.png")).toBe(true);

    await vaultAdapter.writeText("Diário/2026/Dezembro/nota.md", "# Olá");
    expect(adapter.mkdirCalls).toEqual([
      "Notas/Projeto",
      "Notas/Projeto/Sub",
      "Diário",
      "Diário/2026",
      "Diário/2026/Dezembro",
    ]);
    expect(adapter.writeTextCalls).toEqual(["Diário/2026/Dezembro/nota.md"]);
    expect(await vaultAdapter.readText("Diário/2026/Dezembro/nota.md")).toBe("# Olá");

    await vaultAdapter.deleteFile("Diário/2026/Dezembro/nota.md");
    expect(adapter.removeCalls).toEqual(["Diário/2026/Dezembro/nota.md"]);
  });

  it("maps listVaultFiles and recursively traverses configDir via adapter.list and adapter.stat", async () => {
    const adapter = new FakeObsidianDataAdapter();
    adapter.seedFile(".obsidian/app.json", '{"theme":"obsidian"}', 100);
    adapter.seedFile(".obsidian/snippets/custom.css", "body {}", 200);
    adapter.seedFile(".obsidian/plugins/other/main.js", "console.log(1)", 300);
    adapter.seedFolder(".obsidian/empty-dir");

    const { app } = createMockApp({
      configDir: ".obsidian",
      vaultFiles: [{ path: "Notas/Oi.md", mtime: 500, size: 12 }],
      adapter,
    });
    const vaultAdapter = new ObsidianVaultAdapter(app);

    expect(vaultAdapter.getConfigDir()).toBe(".obsidian");
    expect(vaultAdapter.listVaultFiles()).toEqual([{ path: "Notas/Oi.md", mtime: 500, size: 12 }]);

    const configFiles = await vaultAdapter.listConfigFiles();
    expect(configFiles.map((f) => f.path).sort()).toEqual([
      ".obsidian/app.json",
      ".obsidian/plugins/other/main.js",
      ".obsidian/snippets/custom.css",
    ]);
    expect(adapter.listCalls).toContain(".obsidian");
    expect(adapter.listCalls).toContain(".obsidian/snippets");
    expect(adapter.listCalls).toContain(".obsidian/plugins/other");
    expect(adapter.statCalls).toContain(".obsidian/snippets/custom.css");
  });
});

describe("StatusBarItem, ManualGitHubSyncSettingTab, and LocalStatusModal", () => {
  beforeEach(() => {
    __resetObsidian();
  });

  it("StatusBarItem renders PT-BR labels, toggles CSS classes, sets aria-label, and handles clicks", () => {
    const { app } = createMockApp();
    const mockPlugin = new MockPlugin(app as never, createManifest());
    const statusBar = new StatusBarItem(mockPlugin as unknown as ManualGitHubVaultSyncPlugin);
    const el = mockPlugin.__statusBarItems[0];

    expect(el.hasClass("manual-github-vault-sync-status")).toBe(true);
    expect(el.textContent).toBe("✓ Atualizado");

    const expected: Array<{ status: SyncStatus; label: string; syncing: boolean; error: boolean; conflict: boolean }> = [
      { status: "pulling", label: "Baixando do GitHub…", syncing: true, error: false, conflict: false },
      { status: "pushing", label: "Enviando ao GitHub…", syncing: true, error: false, conflict: false },
      { status: "testing", label: "Testando GitHub…", syncing: true, error: false, conflict: false },
      { status: "conflict", label: "⚠ Conflito", syncing: false, error: false, conflict: true },
      { status: "error", label: "✗ Erro de sync", syncing: false, error: true, conflict: false },
      { status: "idle", label: "✓ Atualizado", syncing: false, error: false, conflict: false },
    ];

    for (const item of expected) {
      statusBar.set(item.status, "detalhe");
      expect(el.textContent).toBe(item.label);
      expect(el.hasClass("is-syncing")).toBe(item.syncing);
      expect(el.hasClass("is-error")).toBe(item.error);
      expect(el.hasClass("is-conflict")).toBe(item.conflict);
      expect(el.getAttribute("aria-label")).toContain(item.label);
    }

    const onClick = vi.fn();
    statusBar.onClick(onClick);
    el.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("ManualGitHubSyncSettingTab renders PT-BR fields, password PAT input, and Test Connection button", async () => {
    const { app } = createMockApp();
    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    (plugin as unknown as MockPlugin).__data = {
      repoOwner: "octocat",
      repoName: "vault",
      branch: "main",
      githubToken: "github_pat_secret_123",
      includeConfigDir: false,
      excludePatterns: [".obsidian/workspace.json", ".trash/*"],
    };
    await plugin.onload();

    const tab = (plugin as unknown as MockPlugin).__settingTabs[0] as unknown as ManualGitHubSyncSettingTab;
    expect(tab).toBeInstanceOf(ManualGitHubSyncSettingTab);

    let resolveTest!: (val: {
      ok: boolean;
      status: number;
      repoFullName: string;
      canPush: boolean;
      branchExists: boolean;
      isEmptyRepo: boolean;
      headCommitSha: string | null;
      message: string;
    }) => void;
    const testSpy = vi.spyOn(plugin, "testConnection").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTest = resolve;
        }),
    );

    tab.display();

    const patSetting = Setting.__instances.find((s) => s.nameEl.textContent === "Fine-grained PAT");
    expect(patSetting).toBeDefined();
    expect(patSetting?.textComponents[0]?.inputEl.type).toBe("password");
    expect(patSetting?.textComponents[0]?.inputEl.placeholder).toBe("github_pat_...");

    const configToggleSetting = Setting.__instances.find(
      (s) => s.nameEl.textContent === "Sincronizar pasta .obsidian/",
    );
    expect(configToggleSetting).toBeDefined();
    expect(configToggleSetting?.descEl.textContent).toContain("data.json");
    expect(configToggleSetting?.descEl.textContent).toContain("sync-state.json");
    expect(configToggleSetting?.toggleComponents[0]?.getValue()).toBe(false);

    const excludesSetting = Setting.__instances.find(
      (s) => s.nameEl.textContent === "Pastas/Padrões Excluídos",
    );
    expect(excludesSetting).toBeDefined();
    excludesSetting?.textAreaComponents[0]?.triggerChange(".trash/*, privado/*");
    await Promise.resolve();
    expect(plugin.settings.excludePatterns).toEqual([".trash/*", "privado/*"]);

    const testSetting = Setting.__instances.find((s) =>
      s.buttonComponents.some((b) => b.buttonEl.textContent === "Testar Conexão & Permissões"),
    );
    expect(testSetting).toBeDefined();
    const testBtn = testSetting!.buttonComponents[0];

    const clickPromise = testBtn.click();
    expect(testBtn.buttonEl.disabled).toBe(true);
    expect(testSpy).toHaveBeenCalledTimes(1);

    resolveTest({
      ok: true,
      status: 200,
      repoFullName: "octocat/vault",
      canPush: true,
      branchExists: true,
      isEmptyRepo: false,
      headCommitSha: "abc1234567890",
      message: "Conexão verificada com sucesso para \"octocat/vault\".",
    });
    await clickPromise;

    expect(testBtn.buttonEl.disabled).toBe(false);
    const resultBox = (tab.containerEl as unknown as MockElement).find(
      ".manual-github-vault-sync-connection-result",
    );
    expect(resultBox).not.toBeNull();
    expect(resultBox?.hasClass("is-ok")).toBe(true);
    expect(resultBox?.textContent).toContain("Conexão verificada com sucesso");
    expect(resultBox?.textContent).toContain("abc1234");
  });

  it("LocalStatusModal displays clean message or pending file lists with unsafe details", () => {
    const { app } = createMockApp();
    const cleanSummary: LocalStatusSummary = {
      created: [],
      modified: [],
      deleted: [],
      unchangedCount: 7,
      skippedUnsafe: [],
    };
    const cleanModal = new LocalStatusModal(app, cleanSummary);
    cleanModal.open();
    expect((cleanModal.contentEl as unknown as MockElement).textContent).toContain(
      "Nenhuma alteração pendente no cofre.",
    );

    const dirtySummary: LocalStatusSummary = {
      created: ["Notas/Nova.md"],
      modified: ["Notas/Editada.md"],
      deleted: ["Notas/Apagada.md"],
      unchangedCount: 4,
      skippedUnsafe: [{ path: "bad<file>.md", kind: "windows-invalid", detail: 'illegal character in "bad<file>.md"' }],
    };
    const dirtyModal = new LocalStatusModal(app, dirtySummary);
    dirtyModal.open();
    const text = (dirtyModal.contentEl as unknown as MockElement).textContent;
    expect(text).toContain("Criados");
    expect(text).toContain("Notas/Nova.md");
    expect(text).toContain("Modificados");
    expect(text).toContain("Notas/Editada.md");
    expect(text).toContain("Removidos");
    expect(text).toContain("Notas/Apagada.md");
    expect(text).toContain("bad<file>.md");
    expect(text).toContain("illegal character");
  });
});

describe("ManualGitHubVaultSyncPlugin", () => {
  beforeEach(() => {
    __resetObsidian();
  });

  it("onload registers exact 3 commands and 2 ribbon icons with zero network calls, vault listeners, intervals, or onLayoutReady", async () => {
    const { app, vaultOnSpy, onLayoutReadySpy } = createMockApp();
    const requestSpy = vi.fn(async () => {
      throw new Error("network must not be called in onload");
    });
    __setRequestUrlHandler(requestSpy);
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    const registerIntervalSpy = vi.spyOn(plugin, "registerInterval");

    await plugin.onload();

    const mockPlugin = plugin as unknown as MockPlugin;
    expect(mockPlugin.__commands.map((c) => ({ id: c.id, name: c.name }))).toEqual([
      { id: "pull", name: "Manual GitHub Sync: Pull (Baixar alterações do GitHub)" },
      { id: "push", name: "Manual GitHub Sync: Push (Enviar alterações para o GitHub)" },
      { id: "status", name: "Manual GitHub Sync: Verificar Status / Diff Local" },
    ]);

    expect(
      mockPlugin.__ribbonIcons.map((r) => ({ icon: r.icon, title: r.title })),
    ).toEqual([
      { icon: "download-cloud", title: "Manual GitHub Sync: Pull" },
      { icon: "upload-cloud", title: "Manual GitHub Sync: Push" },
    ]);

    expect(mockPlugin.__settingTabs).toHaveLength(1);
    expect(mockPlugin.__statusBarItems).toHaveLength(1);
    expect(mockPlugin.__statusBarItems[0].textContent).toBe("✓ Atualizado");

    expect(requestSpy).not.toHaveBeenCalled();
    expect(vaultOnSpy).not.toHaveBeenCalled();
    expect(registerIntervalSpy).not.toHaveBeenCalled();
    expect(onLayoutReadySpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(plugin.settings).toEqual(DEFAULT_SETTINGS);

    setIntervalSpy.mockRestore();
  });

  it("blocks overlapping runPull/runPush via concurrency guard, sanitizes PAT in error notices, and releases lock on error", async () => {
    const secretPat = "github_pat_super_secret_xyz+123=";
    const { app } = createMockApp();
    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    (plugin as unknown as MockPlugin).__data = {
      repoOwner: "octocat",
      repoName: "obsidian-vault",
      branch: "main",
      githubToken: secretPat,
      includeConfigDir: false,
      excludePatterns: [],
    };
    await plugin.onload();

    let rejectNetwork!: (err: Error) => void;
    let markNetworkStarted!: () => void;
    const networkStarted = new Promise<void>((resolve) => {
      markNetworkStarted = resolve;
    });
    let requestCount = 0;
    __setRequestUrlHandler(
      () =>
        new Promise((_resolve, reject) => {
          requestCount++;
          rejectNetwork = reject;
          markNetworkStarted();
        }),
    );

    const firstPullPromise = plugin.runPull();
    const overlappingPush = await plugin.runPush();
    await networkStarted;
    const overlappingPull = await plugin.runPull();

    expect(overlappingPush).toBeNull();
    expect(overlappingPull).toBeNull();
    expect(requestCount).toBe(1);
    expect(__notices).toContain("Sincronização já em andamento. Aguarde a conclusão.");

    rejectNetwork(
      new Error(`Falha de rede com token ${secretPat} e codificado ${encodeURIComponent(secretPat)}`),
    );
    const firstResult = await firstPullPromise;

    expect(firstResult).toBeNull();
    expect((plugin as unknown as MockPlugin).__statusBarItems[0].textContent).toBe("✗ Erro de sync");
    const joinedNotices = __notices.join("\n");
    expect(joinedNotices).toContain("[REDACTED]");
    expect(joinedNotices).not.toContain(secretPat);
    expect(joinedNotices).not.toContain(encodeURIComponent(secretPat));

    // Lock must be released after failure so a subsequent sync can run.
    __setRequestUrlHandler(async (params) => {
      if (params.url.endsWith("/git/ref/heads/main")) {
        return {
          status: 409,
          headers: {},
          arrayBuffer: new ArrayBuffer(0),
          text: '{"message":"Git Repository is empty."}',
          json: { message: "Git Repository is empty." },
        };
      }
      throw new Error(`Unexpected URL: ${params.url}`);
    });

    const nextPush = await plugin.runPush();
    expect(nextPush).toEqual({
      status: "no-changes",
      commitSha: null,
      uploaded: 0,
      deleted: 0,
      bootstrappedEmptyRepo: false,
      skippedUnsafe: [],
    });
    expect((plugin as unknown as MockPlugin).__statusBarItems[0].textContent).toBe("✓ Atualizado");
  });

  it("opens LocalStatusModal offline when executing the status command", async () => {
    const { app } = createMockApp({
      vaultFiles: [{ path: "Notas/Local.md", mtime: 100, size: 5 }],
    });
    const adapter = app.vault.adapter as unknown as FakeObsidianDataAdapter;
    adapter.seedFile("Notas/Local.md", "hello", 100);

    const requestSpy = vi.fn();
    __setRequestUrlHandler(requestSpy);

    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    await plugin.onload();

    const statusCmd = (plugin as unknown as MockPlugin).__commands.find((c) => c.id === "status");
    expect(statusCmd).toBeDefined();
    statusCmd!.callback?.();

    await vi.waitFor(() => {
      expect(Modal.__openedModals).toHaveLength(1);
    });
    expect(requestSpy).not.toHaveBeenCalled();
    expect(Modal.__openedModals[0]).toBeInstanceOf(LocalStatusModal);
    expect((Modal.__openedModals[0].contentEl as unknown as MockElement).textContent).toContain(
      "Notas/Local.md",
    );
  });

  it("testConnection validates missing fields without network and transitions status bar when testing", async () => {
    const { app } = createMockApp();
    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    await plugin.onload();

    const requestSpy = vi.fn();
    __setRequestUrlHandler(requestSpy);

    const missingResult = await plugin.testConnection();
    expect(missingResult.ok).toBe(false);
    expect(missingResult.message).toContain("Preencha GitHub Owner");
    expect(requestSpy).not.toHaveBeenCalled();

    plugin.settings.repoOwner = "octocat";
    plugin.settings.repoName = "obsidian-vault";
    plugin.settings.branch = "main";
    plugin.settings.githubToken = "github_pat_test_connection";

    __setRequestUrlHandler(async (params) => {
      if (params.url === "https://api.github.com/repos/octocat/obsidian-vault") {
        return {
          status: 200,
          headers: {},
          arrayBuffer: new ArrayBuffer(0),
          text: "",
          json: {
            full_name: "octocat/obsidian-vault",
            permissions: { push: true },
          },
        };
      }
      if (params.url === "https://api.github.com/repos/octocat/obsidian-vault/git/ref/heads/main") {
        return {
          status: 200,
          headers: {},
          arrayBuffer: new ArrayBuffer(0),
          text: "",
          json: {
            object: { sha: "deadbeef1234567890" },
          },
        };
      }
      throw new Error(`Unexpected URL: ${params.url}`);
    });

    const okResult = await plugin.testConnection();
    expect(okResult.ok).toBe(true);
    expect(okResult.canPush).toBe(true);
    expect(okResult.branchExists).toBe(true);
    expect(okResult.headCommitSha).toBe("deadbeef1234567890");
    expect((plugin as unknown as MockPlugin).__statusBarItems[0].textContent).toBe("✓ Atualizado");
  });

  it("guards showLocalStatus with isSyncing, releases lock right after getLocalStatus, and releases lock on rejection", async () => {
    const { app } = createMockApp();
    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    (plugin as unknown as MockPlugin).__data = {
      repoOwner: "octocat",
      repoName: "obsidian-vault",
      branch: "main",
      githubToken: "github_pat_lock_test",
      includeConfigDir: false,
      excludePatterns: [],
    };
    await plugin.onload();

    let rejectPull!: (err: Error) => void;
    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => {
      markPullStarted = resolve;
    });
    __setRequestUrlHandler(
      () =>
        new Promise((_resolve, reject) => {
          rejectPull = reject;
          markPullStarted();
        }),
    );

    const pullPromise = plugin.runPull();
    await pullStarted;

    // 1. showLocalStatus must be blocked while runPull is active.
    await plugin.showLocalStatus();
    expect(Modal.__openedModals).toHaveLength(0);
    expect(__notices).toContain("Sincronização já em andamento. Aguarde a conclusão.");

    rejectPull(new Error("abort pull"));
    await pullPromise;

    // 2. While getLocalStatus is pending, overlapping runPush is blocked; once getLocalStatus
    // finishes (with LocalStatusModal still open), isSyncing is already released.
    const engine = (plugin as unknown as {
      engine: { getLocalStatus: (opts: unknown) => Promise<LocalStatusSummary> };
    }).engine;
    let resolveStatus!: (summary: LocalStatusSummary) => void;
    const statusSpy = vi.spyOn(engine, "getLocalStatus").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    );

    const statusPromise = plugin.showLocalStatus();
    expect(await plugin.runPush()).toBeNull();
    expect(statusSpy).toHaveBeenCalledTimes(1);

    resolveStatus({
      created: ["Notas/Nova.md"],
      modified: [],
      deleted: [],
      unchangedCount: 0,
      skippedUnsafe: [],
    });
    await statusPromise;

    expect(Modal.__openedModals).toHaveLength(1);

    __setRequestUrlHandler(async (params) => {
      if (params.url.endsWith("/git/ref/heads/main")) {
        return {
          status: 409,
          headers: {},
          arrayBuffer: new ArrayBuffer(0),
          text: '{"message":"Git Repository is empty."}',
          json: { message: "Git Repository is empty." },
        };
      }
      throw new Error(`Unexpected URL: ${params.url}`);
    });
    // Lock must already be released even though LocalStatusModal was never closed.
    const pushWhileModalOpen = await plugin.runPush();
    expect(pushWhileModalOpen?.status).toBe("no-changes");

    // 3. When getLocalStatus rejects, LocalStatusModal must not open and lock must be released.
    vi.spyOn(engine, "getLocalStatus").mockRejectedValueOnce(
      new Error("falha local github_pat_lock_test"),
    );
    await plugin.showLocalStatus();
    expect(Modal.__openedModals).toHaveLength(1);
    expect(__notices.join("\n")).toContain("[REDACTED]");
    expect(__notices.join("\n")).not.toContain("github_pat_lock_test");

    const pushAfterError = await plugin.runPush();
    expect(pushAfterError?.status).toBe("no-changes");
  });

  it("surfaces Pull skippedUnsafe notice only for unsafe paths not already listed in warnings", async () => {
    const { app } = createMockApp();
    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    (plugin as unknown as MockPlugin).__data = {
      repoOwner: "octocat",
      repoName: "obsidian-vault",
      branch: "main",
      githubToken: "github_pat_pull_unsafe",
      includeConfigDir: false,
      excludePatterns: [],
    };
    await plugin.onload();

    const engine = (plugin as unknown as {
      engine: { pull: (cfg: unknown, opts: unknown) => Promise<unknown> };
    }).engine;

    // Case 1: unwarned skippedUnsafe path must produce a Notice.
    vi.spyOn(engine, "pull").mockResolvedValueOnce({
      status: "pulled",
      commitSha: "1111111",
      downloaded: 1,
      deleted: 0,
      conflictsResolved: 0,
      conflictCopiesCreated: 0,
      skippedUnsafe: [
        { path: "local<bad>.md", kind: "windows-invalid", detail: 'illegal character in "local<bad>.md"' },
      ],
      warnings: [],
    });

    await plugin.runPull();
    expect(__notices).toContain("1 arquivo(s) ignorado(s) por segurança de caminho.");

    // Case 2: skippedUnsafe path already mentioned in warnings must not produce a duplicate summary Notice.
    __notices.length = 0;
    vi.spyOn(engine, "pull").mockResolvedValueOnce({
      status: "pulled",
      commitSha: "2222222",
      downloaded: 0,
      deleted: 0,
      conflictsResolved: 0,
      conflictCopiesCreated: 0,
      skippedUnsafe: [
        { path: "remote<bad>.md", kind: "windows-invalid", detail: 'illegal character in "remote<bad>.md"' },
      ],
      warnings: ['Arquivo "remote<bad>.md" ignorado por segurança de caminho e mantido localmente.'],
    });

    await plugin.runPull();
    expect(__notices).toContain(
      'Arquivo "remote<bad>.md" ignorado por segurança de caminho e mantido localmente.',
    );
    expect(__notices.some((n) => n.includes("ignorado(s) por segurança de caminho"))).toBe(false);
  });

  it("settings tab omits misleading repo/branch details on status 0 or non-200 and sanitizes trimmed PAT", async () => {
    const { app } = createMockApp();
    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    (plugin as unknown as MockPlugin).__data = {
      repoOwner: "",
      repoName: "",
      branch: "main",
      githubToken: "  github_pat_trimmed_secret  ",
      includeConfigDir: false,
      excludePatterns: [],
    };
    await plugin.onload();

    const tab = (plugin as unknown as MockPlugin).__settingTabs[0] as unknown as ManualGitHubSyncSettingTab;

    // Status 0 (missing fields)
    vi.spyOn(plugin, "testConnection").mockResolvedValueOnce({
      ok: false,
      status: 0,
      repoFullName: "/",
      canPush: false,
      branchExists: false,
      isEmptyRepo: false,
      headCommitSha: null,
      message: "Preencha GitHub Owner antes de testar.",
    });
    tab.display();
    let testBtn = Setting.__instances
      .flatMap((s) => s.buttonComponents)
      .find((b) => b.buttonEl.textContent === "Testar Conexão & Permissões")!;
    await testBtn.click();

    let resultBox = (tab.containerEl as unknown as MockElement).find(
      ".manual-github-vault-sync-connection-result",
    )!;
    expect(resultBox.textContent).toContain("Preencha GitHub Owner");
    expect(resultBox.textContent).not.toContain("HTTP 0");
    expect(resultBox.textContent).not.toContain("Repositório:");
    expect(resultBox.textContent).not.toContain("Branch:");

    // Status 404 (not found)
    vi.spyOn(plugin, "testConnection").mockResolvedValueOnce({
      ok: false,
      status: 404,
      repoFullName: "octocat/missing",
      canPush: false,
      branchExists: false,
      isEmptyRepo: false,
      headCommitSha: null,
      message: 'Repositório "octocat/missing" não encontrado (404).',
    });
    await testBtn.click();
    expect(resultBox.textContent).toContain("Repositório: octocat/missing (HTTP 404)");
    expect(resultBox.textContent).not.toContain("Branch:");
    expect(resultBox.textContent).not.toContain("Permissão de escrita");

    // Rejected error containing trimmed token
    vi.spyOn(plugin, "testConnection").mockRejectedValueOnce(
      new Error("Erro inesperado com github_pat_trimmed_secret"),
    );
    await testBtn.click();
    expect(resultBox.hasClass("is-error")).toBe(true);
    expect(resultBox.textContent).toContain("[REDACTED]");
    expect(resultBox.textContent).not.toContain("github_pat_trimmed_secret");
  });

  it("does not redact whitespace when githubToken is whitespace-only in UI and status notices", async () => {
    const { app } = createMockApp();
    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    (plugin as unknown as MockPlugin).__data = {
      repoOwner: "octocat",
      repoName: "obsidian-vault",
      branch: "main",
      githubToken: "   ",
      includeConfigDir: false,
      excludePatterns: [],
    };
    await plugin.onload();

    const engine = (plugin as unknown as {
      engine: {
        pull: (cfg: unknown, opts: unknown) => Promise<unknown>;
      };
    }).engine;

    vi.spyOn(engine, "pull").mockRejectedValueOnce(new Error("Erro com   espacos"));
    await plugin.runPull();
    expect(__notices).toContain(`${PLUGIN_NAME}: Erro com   espacos`);
    expect(__notices.join("\n")).not.toContain("[REDACTED]");
    expect((plugin as unknown as MockPlugin).__statusBarItems[0].getAttribute("aria-label")).not.toContain(
      "[REDACTED]",
    );

    const tab = (plugin as unknown as MockPlugin).__settingTabs[0] as unknown as ManualGitHubSyncSettingTab;
    vi.spyOn(plugin, "testConnection").mockRejectedValueOnce(
      new Error("Falha   sem token real"),
    );
    tab.display();
    const testBtn = Setting.__instances
      .flatMap((s) => s.buttonComponents)
      .find((b) => b.buttonEl.textContent === "Testar Conexão & Permissões")!;
    await testBtn.click();

    const resultBox = (tab.containerEl as unknown as MockElement).find(
      ".manual-github-vault-sync-connection-result",
    )!;
    expect(resultBox.textContent).toBe("Falha   sem token real");
    expect(resultBox.textContent).not.toContain("[REDACTED]");
  });

  it("deduplicates skippedUnsafe paths when notifying push result", async () => {
    const { app } = createMockApp();
    const plugin = new ManualGitHubVaultSyncPlugin(app, createManifest());
    (plugin as unknown as MockPlugin).__data = {
      repoOwner: "octocat",
      repoName: "obsidian-vault",
      branch: "main",
      githubToken: "github_pat_push_unsafe",
      includeConfigDir: false,
      excludePatterns: [],
    };
    await plugin.onload();

    const engine = (plugin as unknown as {
      engine: {
        push: (cfg: unknown, opts: unknown) => Promise<unknown>;
      };
    }).engine;

    vi.spyOn(engine, "push").mockResolvedValueOnce({
      status: "pushed",
      commitSha: "abc1234",
      uploaded: 1,
      deleted: 0,
      bootstrappedEmptyRepo: false,
      skippedUnsafe: [
        {
          path: "bad:Cafe\u0301.md",
          kind: "windows-invalid",
          detail: 'illegal character in "bad:Cafe\u0301.md"',
        },
        {
          path: "bad:Cafe\u0301.md",
          kind: "non-nfc",
          detail: "filename is not NFC-normalised",
        },
      ],
    });

    await plugin.runPush();

    expect(__notices).toContain("1 arquivo(s) ignorado(s) por segurança de caminho.");
    expect(__notices.some((n) => n.includes("2 arquivo(s)"))).toBe(false);
  });
});
