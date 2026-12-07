import { type App, Notice, Platform, Plugin, normalizePath } from "obsidian";
import { PLUGIN_NAME } from "./constants";
import { GitHubClient } from "./github/api";
import { SyncEngine } from "./sync/engine";
import {
  type ConnectionTestResult,
  DEFAULT_SETTINGS,
  type GitHubConfig,
  type LocalStatusSummary,
  type PluginSettings,
  type PullResult,
  type PushResult,
  type SyncStatus,
  type VaultFileMeta,
  type VaultPort,
} from "./types";
import { ConflictResolutionModal } from "./ui/conflict-modal";
import { ManualGitHubSyncSettingTab } from "./ui/settings-tab";
import { StatusBarItem } from "./ui/status-bar";
import { LocalStatusModal } from "./ui/status-modal";
import { sanitizeErrorMessage } from "./util/security";

/**
 * VaultPort implementation backed by Obsidian's `Vault` and low-level `DataAdapter`.
 */
export class ObsidianVaultAdapter implements VaultPort {
  constructor(private readonly app: App) {}

  getConfigDir(): string {
    return this.app.vault.configDir;
  }

  listVaultFiles(): VaultFileMeta[] {
    return this.app.vault.getFiles().map((file) => ({
      path: file.path,
      mtime: file.stat.mtime,
      size: file.stat.size,
    }));
  }

  async listConfigFiles(): Promise<VaultFileMeta[]> {
    const adapter = this.app.vault.adapter;
    const rootDir = normalizePath(this.getConfigDir());
    if (!rootDir || !(await adapter.exists(rootDir))) {
      return [];
    }

    const results: VaultFileMeta[] = [];
    const queue: string[] = [rootDir];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const currentDir = queue.shift()!;
      if (visited.has(currentDir)) {
        continue;
      }
      visited.add(currentDir);

      const listed = await adapter.list(currentDir);
      for (const rawFilePath of listed.files) {
        const filePath = normalizePath(rawFilePath);
        const stat = await adapter.stat(filePath);
        if (stat && stat.type === "file") {
          results.push({
            path: filePath,
            mtime: stat.mtime,
            size: stat.size,
          });
        }
      }

      for (const rawFolderPath of listed.folders) {
        const folderPath = normalizePath(rawFolderPath);
        if (folderPath && !visited.has(folderPath)) {
          queue.push(folderPath);
        }
      }
    }

    return results;
  }

  async ensureParentDirs(path: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    const normalized = normalizePath(path);
    const segments = normalized.split("/").filter((segment) => segment.length > 0);
    if (segments.length <= 1) {
      return;
    }

    for (let i = 1; i < segments.length; i++) {
      const dir = segments.slice(0, i).join("/");
      if (!(await adapter.exists(dir))) {
        try {
          await adapter.mkdir(dir);
        } catch (err) {
          if (!(await adapter.exists(dir))) {
            throw err;
          }
        }
      }
    }
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    return this.app.vault.adapter.readBinary(normalizePath(path));
  }

  async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    const normalized = normalizePath(path);
    await this.ensureParentDirs(normalized);
    await this.app.vault.adapter.writeBinary(normalized, data);
  }

  async deleteFile(path: string): Promise<void> {
    await this.app.vault.adapter.remove(normalizePath(path));
  }

  async exists(path: string): Promise<boolean> {
    return this.app.vault.adapter.exists(normalizePath(path));
  }

  async readText(path: string): Promise<string> {
    return this.app.vault.adapter.read(normalizePath(path));
  }

  async writeText(path: string, content: string): Promise<void> {
    const normalized = normalizePath(path);
    await this.ensureParentDirs(normalized);
    await this.app.vault.adapter.write(normalized, content);
  }
}

/**
 * Manual-only, deterministic GitHub sync plugin entrypoint for Desktop and Mobile Obsidian.
 */
export default class ManualGitHubVaultSyncPlugin extends Plugin {
  settings: PluginSettings = {
    ...DEFAULT_SETTINGS,
    excludePatterns: [...DEFAULT_SETTINGS.excludePatterns],
  };

  private isSyncing = false;
  private github!: GitHubClient;
  private engine!: SyncEngine;
  private statusBar!: StatusBarItem;
  private pullRibbonEl: HTMLElement | null = null;
  private pushRibbonEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.github = new GitHubClient();
    const vaultAdapter = new ObsidianVaultAdapter(this.app);
    this.engine = new SyncEngine({
      vault: vaultAdapter,
      github: this.github,
      conflicts: {
        resolveTextConflict: (input) => ConflictResolutionModal.prompt(this.app, input),
      },
      platform: {
        isMobile: Platform.isMobile,
      },
    });

    this.statusBar = new StatusBarItem(this);
    this.statusBar.onClick(() => {
      void this.showLocalStatus();
    });

    this.addSettingTab(new ManualGitHubSyncSettingTab(this.app, this));

    this.addCommand({
      id: "pull",
      name: "Manual GitHub Sync: Pull (Baixar alterações do GitHub)",
      callback: () => {
        void this.runPull();
      },
    });

    this.addCommand({
      id: "push",
      name: "Manual GitHub Sync: Push (Enviar alterações para o GitHub)",
      callback: () => {
        void this.runPush();
      },
    });

    this.addCommand({
      id: "status",
      name: "Manual GitHub Sync: Verificar Status / Diff Local",
      callback: () => {
        void this.showLocalStatus();
      },
    });

    this.pullRibbonEl = this.addRibbonIcon("download-cloud", "Manual GitHub Sync: Pull", () => {
      void this.runPull();
    });
    this.pullRibbonEl.addClass("manual-github-vault-sync-ribbon");

    this.pushRibbonEl = this.addRibbonIcon("upload-cloud", "Manual GitHub Sync: Push", () => {
      void this.runPush();
    });
    this.pushRibbonEl.addClass("manual-github-vault-sync-ribbon");
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<PluginSettings> | null | undefined;
    this.settings = {
      repoOwner: typeof saved?.repoOwner === "string" ? saved.repoOwner : DEFAULT_SETTINGS.repoOwner,
      repoName: typeof saved?.repoName === "string" ? saved.repoName : DEFAULT_SETTINGS.repoName,
      branch: typeof saved?.branch === "string" ? saved.branch : DEFAULT_SETTINGS.branch,
      githubToken:
        typeof saved?.githubToken === "string" ? saved.githubToken : DEFAULT_SETTINGS.githubToken,
      includeConfigDir:
        typeof saved?.includeConfigDir === "boolean"
          ? saved.includeConfigDir
          : DEFAULT_SETTINGS.includeConfigDir,
      excludePatterns: Array.isArray(saved?.excludePatterns)
        ? saved.excludePatterns.filter((item): item is string => typeof item === "string")
        : [...DEFAULT_SETTINGS.excludePatterns],
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async runPull(): Promise<PullResult | null> {
    if (!this.acquireSyncLock()) {
      return null;
    }

    try {
      const result = await this.engine.pull(this.getGitHubConfig(), {
        includeConfigDir: this.settings.includeConfigDir,
        excludePatterns: this.settings.excludePatterns,
        onStatusChange: (status, detail) => this.updateStatus(status, detail),
      });
      this.notifyPullResult(result);
      return result;
    } catch (err) {
      this.handleSyncError(err);
      return null;
    } finally {
      this.isSyncing = false;
    }
  }

  async runPush(): Promise<PushResult | null> {
    if (!this.acquireSyncLock()) {
      return null;
    }

    try {
      const result = await this.engine.push(this.getGitHubConfig(), {
        includeConfigDir: this.settings.includeConfigDir,
        excludePatterns: this.settings.excludePatterns,
        onStatusChange: (status, detail) => this.updateStatus(status, detail),
      });
      this.notifyPushResult(result);
      return result;
    } catch (err) {
      this.handleSyncError(err);
      return null;
    } finally {
      this.isSyncing = false;
    }
  }

  async showLocalStatus(): Promise<void> {
    if (!this.acquireSyncLock()) {
      return;
    }

    let summary: LocalStatusSummary | null = null;
    try {
      summary = await this.engine.getLocalStatus({
        includeConfigDir: this.settings.includeConfigDir,
        excludePatterns: this.settings.excludePatterns,
      });
    } catch (err) {
      this.handleSyncError(err);
    } finally {
      this.isSyncing = false;
    }

    if (summary) {
      new LocalStatusModal(this.app, summary).open();
    }
  }

  async testConnection(): Promise<ConnectionTestResult> {
    const config = this.getGitHubConfig();
    if (
      !config.repoOwner.trim() ||
      !config.repoName.trim() ||
      !config.branch.trim() ||
      !config.githubToken.trim()
    ) {
      return {
        ok: false,
        status: 0,
        repoFullName: `${config.repoOwner.trim()}/${config.repoName.trim()}`,
        canPush: false,
        branchExists: false,
        isEmptyRepo: false,
        headCommitSha: null,
        message:
          "Preencha GitHub Owner, Repository Name, Branch e Fine-grained PAT antes de testar a conexão.",
      };
    }

    if (!this.isSyncing) {
      this.updateStatus("testing");
    }
    try {
      const result = await this.github.testConnection({
        repoOwner: config.repoOwner.trim(),
        repoName: config.repoName.trim(),
        branch: config.branch.trim(),
        githubToken: config.githubToken.trim(),
      });
      if (!this.isSyncing) {
        this.updateStatus(result.ok ? "idle" : "error", result.ok ? undefined : result.message);
      }
      return result;
    } catch (err) {
      const safeMessage = this.sanitizeWithCurrentToken(
        err instanceof Error ? err.message : String(err),
      );
      if (!this.isSyncing) {
        this.updateStatus("error", safeMessage);
      }
      return {
        ok: false,
        status: 0,
        repoFullName: `${config.repoOwner.trim()}/${config.repoName.trim()}`,
        canPush: false,
        branchExists: false,
        isEmptyRepo: false,
        headCommitSha: null,
        message: safeMessage,
      };
    }
  }

  private acquireSyncLock(): boolean {
    if (this.isSyncing) {
      new Notice("Sincronização já em andamento. Aguarde a conclusão.");
      return false;
    }
    this.isSyncing = true;
    return true;
  }

  private getGitHubConfig(): GitHubConfig {
    return {
      repoOwner: this.settings.repoOwner,
      repoName: this.settings.repoName,
      branch: this.settings.branch,
      githubToken: this.settings.githubToken,
    };
  }

  private updateStatus(status: SyncStatus, detail?: string): void {
    const safeDetail = detail ? this.sanitizeWithCurrentToken(detail) : undefined;
    this.statusBar.set(status, safeDetail);
    this.pullRibbonEl?.toggleClass("is-syncing", status === "pulling");
    this.pushRibbonEl?.toggleClass("is-syncing", status === "pushing");
    this.pullRibbonEl?.toggleClass("is-error", status === "error");
    this.pushRibbonEl?.toggleClass("is-error", status === "error");
    this.pullRibbonEl?.toggleClass("is-conflict", status === "conflict");
    this.pushRibbonEl?.toggleClass("is-conflict", status === "conflict");
  }

  private sanitizeWithCurrentToken(message: string): string {
    const rawToken = this.settings.githubToken;
    let sanitized = sanitizeErrorMessage(message, rawToken);
    const trimmedToken = rawToken.trim();
    if (trimmedToken && trimmedToken !== rawToken) {
      sanitized = sanitizeErrorMessage(sanitized, trimmedToken);
    }
    return sanitized;
  }

  private handleSyncError(err: unknown): void {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const safeMessage = this.sanitizeWithCurrentToken(rawMessage);
    this.updateStatus("error", safeMessage);
    new Notice(`${PLUGIN_NAME}: ${safeMessage}`);
  }

  private notifyPullResult(result: PullResult): void {
    if (result.status === "empty-repo") {
      new Notice("Repositório remoto está vazio. Nenhuma alteração baixada.");
    } else if (result.status === "up-to-date") {
      new Notice("Cofre já está atualizado com o GitHub.");
    } else {
      new Notice(
        `Pull concluído: ${result.downloaded} baixado(s), ${result.deleted} removido(s), ${result.conflictsResolved} conflito(s) resolvido(s).`,
      );
    }

    for (const warning of result.warnings) {
      new Notice(this.sanitizeWithCurrentToken(warning));
    }

    const unwarnedPaths = new Set<string>();
    for (const item of result.skippedUnsafe) {
      const alreadyWarned = result.warnings.some(
        (warning) => warning.includes(`"${item.path}"`) || warning.split(/\s+/).includes(item.path),
      );
      if (!alreadyWarned) {
        unwarnedPaths.add(item.path);
      }
    }
    if (unwarnedPaths.size > 0) {
      new Notice(`${unwarnedPaths.size} arquivo(s) ignorado(s) por segurança de caminho.`);
    }
  }

  private notifyPushResult(result: PushResult): void {
    if (result.status === "no-changes") {
      new Notice("Nenhuma alteração local para enviar ao GitHub.");
    } else {
      new Notice(`Push concluído: ${result.uploaded} enviado(s), ${result.deleted} removido(s).`);
    }

    if (result.skippedUnsafe.length > 0) {
      new Notice(
        `${result.skippedUnsafe.length} arquivo(s) ignorado(s) por segurança de caminho.`,
      );
    }
  }
}
