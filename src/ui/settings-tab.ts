import { type App, PluginSettingTab, Setting } from "obsidian";
import { DEFAULT_BRANCH } from "../constants";
import type ManualGitHubVaultSyncPlugin from "../main";
import type { ConnectionTestResult } from "../types";
import {
  formatExcludePatternsInput,
  parseExcludePatternsInput,
  sanitizeErrorMessage,
} from "../util/security";

/**
 * Obsidian settings tab for configuring GitHub repository, PAT, exclusions, and testing access.
 */
export class ManualGitHubSyncSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: ManualGitHubVaultSyncPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Manual GitHub Vault Sync").setHeading();

    new Setting(containerEl)
      .setName("GitHub Owner")
      .setDesc("Usuário ou organização proprietária do repositório privado no GitHub.")
      .addText((text) =>
        text
          .setPlaceholder("ex: meu-usuario")
          .setValue(this.plugin.settings.repoOwner)
          .onChange(async (value) => {
            this.plugin.settings.repoOwner = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Repository Name")
      .setDesc("Nome do repositório privado no GitHub.")
      .addText((text) =>
        text
          .setPlaceholder("ex: meu-cofre-obsidian")
          .setValue(this.plugin.settings.repoName)
          .onChange(async (value) => {
            this.plugin.settings.repoName = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Branch")
      .setDesc("Branch alvo para Pull e Push (padrão: main).")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_BRANCH)
          .setValue(this.plugin.settings.branch)
          .onChange(async (value) => {
            this.plugin.settings.branch = value.trim() || DEFAULT_BRANCH;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Fine-grained PAT")
      .setDesc(
        "Token pessoal com permissão Contents: Read and write. Armazenado apenas localmente em data.json e nunca sincronizado.",
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text.inputEl.autocomplete = "off";
        text
          .setPlaceholder("github_pat_...")
          .setValue(this.plugin.settings.githubToken)
          .onChange(async (value) => {
            this.plugin.settings.githubToken = value.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Sincronizar pasta .obsidian/")
      .setDesc(
        "Inclui configurações, temas e snippets da pasta de configuração. Por segurança, data.json e sync-state.json deste plugin são sempre bloqueados.",
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.includeConfigDir).onChange(async (value) => {
          this.plugin.settings.includeConfigDir = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Pastas/Padrões Excluídos")
      .setDesc(
        "Padrões separados por vírgula (ex.: .obsidian/workspace.json, .trash/*, privado/*). Regras de segurança (.git, data.json, sync-state.json) permanecem sempre ativas.",
      )
      .addTextArea((textArea) =>
        textArea
          .setPlaceholder(".obsidian/workspace.json, .trash/*")
          .setValue(formatExcludePatternsInput(this.plugin.settings.excludePatterns))
          .onChange(async (value) => {
            this.plugin.settings.excludePatterns = parseExcludePatternsInput(value);
            await this.plugin.saveSettings();
          }),
      );

    const diagnosticSetting = new Setting(containerEl)
      .setName("Diagnóstico de Conexão")
      .setDesc("Verifica autenticação, permissão de escrita e existência da branch no GitHub.");

    const resultBox = containerEl.createDiv({
      cls: "manual-github-vault-sync-connection-result",
    });

    diagnosticSetting.addButton((button) => {
      button.setButtonText("Testar Conexão & Permissões").setCta();
      button.onClick(async () => {
        button.setDisabled(true);
        button.setButtonText("Testando…");
        try {
          const result = await this.plugin.testConnection();
          this.renderDiagnosticResult(resultBox, result);
        } catch (err) {
          const rawMessage = err instanceof Error ? err.message : String(err);
          const safeMessage = this.sanitizeWithToken(rawMessage);
          this.renderDiagnosticError(resultBox, safeMessage);
        } finally {
          button.setDisabled(false);
          button.setButtonText("Testar Conexão & Permissões");
        }
      });
    });
  }

  private sanitizeWithToken(message: string): string {
    const rawToken = this.plugin.settings.githubToken;
    let sanitized = rawToken ? sanitizeErrorMessage(message, rawToken) : message;
    const trimmedToken = rawToken.trim();
    if (trimmedToken.length > 0 && trimmedToken !== rawToken) {
      sanitized = sanitizeErrorMessage(sanitized, trimmedToken);
    }
    return sanitized;
  }

  private renderDiagnosticResult(resultBox: HTMLElement, result: ConnectionTestResult): void {
    resultBox.empty();
    resultBox.toggleClass("is-ok", result.ok);
    resultBox.toggleClass("is-error", !result.ok);

    const safeMessage = this.sanitizeWithToken(result.message);
    resultBox.createEl("div", { text: safeMessage });

    if (result.status <= 0) {
      return;
    }

    const details = resultBox.createEl("ul");
    details.createEl("li", {
      text: `Repositório: ${this.sanitizeWithToken(result.repoFullName)} (HTTP ${result.status})`,
    });

    if (result.status === 200) {
      details.createEl("li", {
        text: `Permissão de escrita (Push): ${result.canPush ? "Sim (Contents: Read and write)" : "Não (somente leitura ou sem acesso)"}`,
      });
      details.createEl("li", {
        text: result.isEmptyRepo
          ? "Branch: Repositório vazio (pronto para Push inicial)"
          : result.branchExists
            ? "Branch: Encontrada"
            : "Branch: Ainda não existe remotamente",
      });
      if (result.headCommitSha) {
        details.createEl("li", {
          text: `Commit HEAD: ${result.headCommitSha.slice(0, 7)}`,
        });
      }
    }
  }

  private renderDiagnosticError(resultBox: HTMLElement, safeMessage: string): void {
    resultBox.empty();
    resultBox.toggleClass("is-ok", false);
    resultBox.toggleClass("is-error", true);
    resultBox.createEl("div", { text: safeMessage });
  }
}
