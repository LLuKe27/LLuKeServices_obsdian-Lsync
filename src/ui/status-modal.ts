import { type App, Modal } from "obsidian";
import type { LocalStatusSummary } from "../types";

/**
 * Offline diagnostic modal summarizing local pending vault changes and skipped unsafe paths.
 */
export class LocalStatusModal extends Modal {
  constructor(
    app: App,
    private readonly summary: LocalStatusSummary,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("manual-github-vault-sync-status-modal");

    contentEl.createEl("h2", { text: "Status Local do Cofre" });

    const { created, modified, deleted, unchangedCount, skippedUnsafe } = this.summary;
    const hasChanges = created.length > 0 || modified.length > 0 || deleted.length > 0;

    const overviewEl = contentEl.createDiv({ cls: "manual-github-vault-sync-status-section" });
    overviewEl.createEl("p", {
      text: `Criados: ${created.length} | Modificados: ${modified.length} | Removidos: ${deleted.length} | Sem alterações: ${unchangedCount}`,
    });

    if (!hasChanges) {
      overviewEl.createEl("p", {
        cls: "manual-github-vault-sync-status-empty",
        text: "Nenhuma alteração pendente no cofre.",
      });
    }

    this.renderPathListSection(contentEl, "Criados", created);
    this.renderPathListSection(contentEl, "Modificados", modified);
    this.renderPathListSection(contentEl, "Removidos", deleted);

    if (skippedUnsafe.length > 0) {
      const unsafeSection = contentEl.createDiv({
        cls: "manual-github-vault-sync-status-section",
      });
      unsafeSection.createEl("h3", {
        text: `Ignorados por segurança (${skippedUnsafe.length})`,
      });
      const listEl = unsafeSection.createEl("ul", {
        cls: "manual-github-vault-sync-blocked-paths",
      });
      for (const item of skippedUnsafe) {
        listEl.createEl("li", {
          text: `${item.path} — ${item.kind}: ${item.detail}`,
        });
      }
    }

    const actionsEl = contentEl.createDiv({ cls: "manual-github-vault-sync-status-actions" });
    const closeBtn = actionsEl.createEl("button", {
      text: "Fechar",
      attr: { type: "button" },
    });
    closeBtn.onClickEvent(() => {
      this.close();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderPathListSection(
    container: HTMLElement,
    title: string,
    paths: readonly string[],
  ): void {
    if (paths.length === 0) {
      return;
    }
    const section = container.createDiv({ cls: "manual-github-vault-sync-status-section" });
    section.createEl("h3", { text: `${title} (${paths.length})` });
    const listEl = section.createEl("ul");
    for (const filePath of paths) {
      listEl.createEl("li", { text: filePath });
    }
  }
}
