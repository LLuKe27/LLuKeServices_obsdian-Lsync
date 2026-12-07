import type { Plugin } from "obsidian";
import type { SyncStatus } from "../types";

const STATUS_LABELS: Record<SyncStatus, string> = {
  idle: "✓ Atualizado",
  pulling: "Baixando do GitHub…",
  pushing: "Enviando ao GitHub…",
  conflict: "⚠ Conflito",
  error: "✗ Erro de sync",
  testing: "Testando GitHub…",
};

/**
 * Status bar widget reflecting the current manual sync state in PT-BR.
 */
export class StatusBarItem {
  private readonly el: HTMLElement;
  private clickHandler: (() => void) | null = null;

  constructor(plugin: Plugin) {
    this.el = plugin.addStatusBarItem();
    this.el.addClass("manual-github-vault-sync-status");
    this.el.onClickEvent(() => {
      this.clickHandler?.();
    });
    this.set("idle");
  }

  /**
   * Updates the status bar label, CSS state classes, and accessible aria-label.
   */
  set(status: SyncStatus, detail?: string): void {
    const label = STATUS_LABELS[status];
    this.el.setText(label);
    this.el.toggleClass(
      "is-syncing",
      status === "pulling" || status === "pushing" || status === "testing",
    );
    this.el.toggleClass("is-error", status === "error");
    this.el.toggleClass("is-conflict", status === "conflict");
    this.el.setAttribute("aria-label", detail ? `${label}: ${detail}` : label);
  }

  /**
   * Registers the callback invoked when the user clicks the status bar item.
   */
  onClick(cb: () => void): void {
    this.clickHandler = cb;
  }
}
