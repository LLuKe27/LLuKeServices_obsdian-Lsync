import { type App, Modal } from "obsidian";
import type { ConflictResolutionChoice } from "../types";
import { diffLines } from "../util/conflict-diff";

export interface ConflictModalOptions {
  app: App;
  path: string;
  localContent: string;
  remoteContent: string;
  onResolve: (choice: ConflictResolutionChoice) => void;
}

/**
 * Interactive text conflict modal showing line diff, side-by-side previews,
 * and safe fallback to `"save-both"` if closed without an explicit choice.
 */
export class ConflictResolutionModal extends Modal {
  private resolved = false;

  constructor(private readonly options: ConflictModalOptions) {
    super(options.app);
  }

  /**
   * Opens the modal and resolves once the user chooses an action or closes the dialog.
   */
  static prompt(
    app: App,
    input: { path: string; localContent: string; remoteContent: string },
  ): Promise<ConflictResolutionChoice> {
    return new Promise((resolve) => {
      const modal = new ConflictResolutionModal({
        app,
        path: input.path,
        localContent: input.localContent,
        remoteContent: input.remoteContent,
        onResolve: resolve,
      });
      modal.open();
    });
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("manual-github-vault-sync-conflict-modal");

    contentEl.createEl("h2", { text: "Conflito de Sincronização" });
    contentEl.createEl("p", {
      cls: "manual-github-vault-sync-conflict-path",
      text: `Arquivo: ${this.options.path}`,
    });

    const diffEl = contentEl.createDiv({ cls: "manual-github-vault-sync-diff" });
    const lines = diffLines(this.options.localContent, this.options.remoteContent);
    for (const line of lines) {
      if (line.kind === "removed") {
        diffEl.createDiv({
          cls: "manual-github-vault-sync-removed",
          text: `- ${line.text}`,
        });
      } else if (line.kind === "added") {
        diffEl.createDiv({
          cls: "manual-github-vault-sync-added",
          text: `+ ${line.text}`,
        });
      } else {
        diffEl.createDiv({ text: `  ${line.text}` });
      }
    }

    const columnsEl = contentEl.createDiv({ cls: "manual-github-vault-sync-conflict-columns" });

    const localCol = columnsEl.createDiv({ cls: "manual-github-vault-sync-conflict-column" });
    localCol.createDiv({
      cls: "manual-github-vault-sync-conflict-label",
      text: "Local (este dispositivo)",
    });
    localCol.createEl("pre", { text: this.options.localContent });

    const remoteCol = columnsEl.createDiv({ cls: "manual-github-vault-sync-conflict-column" });
    remoteCol.createDiv({
      cls: "manual-github-vault-sync-conflict-label",
      text: "Remoto (GitHub)",
    });
    remoteCol.createEl("pre", { text: this.options.remoteContent });

    const buttonsEl = contentEl.createDiv({ cls: "manual-github-vault-sync-conflict-buttons" });

    this.createActionButton(buttonsEl, "Manter Local", "keep-local");
    this.createActionButton(buttonsEl, "Sobrescrever com Remoto", "use-remote");
    this.createActionButton(buttonsEl, "Salvar Ambos", "save-both", "mod-cta");
  }

  onClose(): void {
    this.contentEl.empty();
    this.finish("save-both", false);
  }

  private createActionButton(
    container: HTMLElement,
    label: string,
    choice: ConflictResolutionChoice,
    extraClass?: string,
  ): void {
    const button = container.createEl("button", {
      text: label,
      cls: extraClass,
      attr: { type: "button" },
    });
    button.onClickEvent(() => {
      this.finish(choice, true);
    });
  }

  private finish(choice: ConflictResolutionChoice, shouldClose: boolean): void {
    if (this.resolved) {
      return;
    }
    this.resolved = true;
    this.options.onResolve(choice);
    if (shouldClose) {
      this.close();
    }
  }
}
