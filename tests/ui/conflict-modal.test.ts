import { readFileSync } from "node:fs";
import type { App } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConflictResolutionChoice } from "../../src/types";
import { ConflictResolutionModal } from "../../src/ui/conflict-modal";
import { App as MockApp, Modal, MockElement, __resetObsidian } from "../mocks/obsidian";

function asMockEl(el: unknown): MockElement {
  return el as MockElement;
}

function findButtonByText(root: MockElement, label: string): MockElement {
  const buttons = root.findAll("button");
  const match = buttons.find((btn) => btn.textContent.trim() === label);
  if (!match) {
    throw new Error(`Button "${label}" not found among: ${buttons.map((b) => b.textContent).join(", ")}`);
  }
  return match;
}

describe("ConflictResolutionModal", () => {
  beforeEach(() => {
    __resetObsidian();
  });

  it("renders file path, line diff (+/-), side-by-side local vs remote previews, and 3 resolution buttons", () => {
    const app = new MockApp() as unknown as App;
    const onResolve = vi.fn();

    const modal = new ConflictResolutionModal({
      app,
      path: "Notas/Diário.md",
      localContent: "linha 1\nversão local\nlinha 3",
      remoteContent: "linha 1\nversão remota\nlinha 3",
      onResolve,
    });

    modal.open();
    const contentEl = asMockEl(modal.contentEl);

    expect(contentEl.textContent).toContain("Notas/Diário.md");
    const removedLines = contentEl.findAll(".manual-github-vault-sync-removed");
    const addedLines = contentEl.findAll(".manual-github-vault-sync-added");
    expect(removedLines.some((el) => el.textContent.includes("- versão local"))).toBe(true);
    expect(addedLines.some((el) => el.textContent.includes("+ versão remota"))).toBe(true);

    const columns = contentEl.findAll(".manual-github-vault-sync-conflict-column");
    expect(columns).toHaveLength(2);
    expect(columns[0].textContent).toContain("Local");
    expect(columns[0].textContent).toContain("versão local");
    expect(columns[1].textContent).toContain("Remoto");
    expect(columns[1].textContent).toContain("versão remota");

    expect(findButtonByText(contentEl, "Manter Local")).toBeDefined();
    expect(findButtonByText(contentEl, "Sobrescrever com Remoto")).toBeDefined();
    expect(findButtonByText(contentEl, "Salvar Ambos")).toBeDefined();
    expect(onResolve).not.toHaveBeenCalled();
  });

  it("resolves keep-local, use-remote, and save-both when each button is clicked", () => {
    const app = new MockApp() as unknown as App;
    const cases: Array<{ label: string; expected: ConflictResolutionChoice }> = [
      { label: "Manter Local", expected: "keep-local" },
      { label: "Sobrescrever com Remoto", expected: "use-remote" },
      { label: "Salvar Ambos", expected: "save-both" },
    ];

    for (const testCase of cases) {
      const onResolve = vi.fn();
      const modal = new ConflictResolutionModal({
        app,
        path: "Notas/Teste.md",
        localContent: "local",
        remoteContent: "remoto",
        onResolve,
      });

      modal.open();
      const btn = findButtonByText(asMockEl(modal.contentEl), testCase.label);
      btn.click();

      expect(onResolve).toHaveBeenCalledTimes(1);
      expect(onResolve).toHaveBeenCalledWith(testCase.expected);

      // Subsequent close must not fire onResolve a second time.
      modal.close();
      expect(onResolve).toHaveBeenCalledTimes(1);
    }
  });

  it("auto-resolves as save-both when closed without clicking and guards against double-close", () => {
    const app = new MockApp() as unknown as App;
    const onResolve = vi.fn();

    const modal = new ConflictResolutionModal({
      app,
      path: "Notas/SemPerda.md",
      localContent: "meu texto",
      remoteContent: "texto remoto",
      onResolve,
    });

    modal.open();
    modal.close();
    modal.close();
    modal.onClose();

    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith("save-both");
  });

  it("supports static ConflictResolutionModal.prompt helper returning the selected choice", async () => {
    const app = new MockApp() as unknown as App;

    const promise = ConflictResolutionModal.prompt(app, {
      path: "Notas/Prompt.md",
      localContent: "local",
      remoteContent: "remoto",
    });

    const opened = Modal.__openedModals[Modal.__openedModals.length - 1];
    expect(opened).toBeDefined();
    findButtonByText(asMockEl(opened.contentEl), "Sobrescrever com Remoto").click();

    await expect(promise).resolves.toBe("use-remote");
  });

  it("defines mobile responsive conflict layout and wrapping buttons in styles.css", () => {
    const css = readFileSync("styles.css", "utf8");
    expect(css).toMatch(/\.manual-github-vault-sync-conflict-buttons\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(css).toMatch(/@media\s*\(\s*max-width:\s*640px\s*\)\s*\{[\s\S]*\.manual-github-vault-sync-conflict-columns\s*\{[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/@media\s*\(\s*max-width:\s*640px\s*\)\s*\{[\s\S]*\.manual-github-vault-sync-conflict-buttons\s+button\s*\{[^}]*width:\s*100%/s);
  });
});
