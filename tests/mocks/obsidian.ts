/**
 * Runtime mock of the `obsidian` module for vitest.
 *
 * Obsidian ships type definitions only, so tests alias `obsidian` to this file
 * (see vitest.config.ts). Only what the code under test touches is implemented;
 * extend it as later tasks need more surface.
 */

export type RequestUrlParam = {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | ArrayBuffer;
  throw?: boolean;
};

export type RequestUrlResponse = {
  status: number;
  headers: Record<string, string>;
  arrayBuffer: ArrayBuffer;
  text: string;
  json: unknown;
};

type RequestHandler = (params: RequestUrlParam) => Promise<RequestUrlResponse> | RequestUrlResponse;

let handler: RequestHandler | null = null;

export function __setRequestUrlHandler(fn: RequestHandler | null): void {
  handler = fn;
}

export const __notices: string[] = [];

export function __resetObsidian(): void {
  handler = null;
  __notices.length = 0;
}

export async function requestUrl(params: RequestUrlParam): Promise<RequestUrlResponse> {
  if (!handler) throw new Error("requestUrl called in test with no handler set");
  return handler(params);
}

export class Notice {
  constructor(public message: string) {
    __notices.push(message);
  }
}

export class TAbstractFile {
  path = "";
}

export class TFile extends TAbstractFile {}

export class TFolder extends TAbstractFile {}

export class Vault {}

export class App {}

export class DataAdapter {}

export class FileSystemAdapter extends DataAdapter {
  getBasePath(): string {
    return "";
  }
}

export class Plugin {
  constructor(public app: App, public manifest: unknown) {}
  addRibbonIcon(): void {}
  addCommand(): void {}
  addSettingTab(): void {}
  registerEvent(): void {}
  async loadData(): Promise<unknown> {
    return null;
  }
  async saveData(): Promise<void> {}
}

export class PluginSettingTab {
  containerEl = { empty() {}, createEl() {}, createDiv() {} };
  constructor(public app: App, public plugin: unknown) {}
  display(): void {}
}

export class Setting {
  constructor(public containerEl: unknown) {}
  setName(): this { return this; }
  setDesc(): this { return this; }
  setHeading(): this { return this; }
  addButton(): this { return this; }
  addToggle(): this { return this; }
  addSlider(): this { return this; }
  addTextArea(): this { return this; }
  addText(): this { return this; }
  addDropdown(): this { return this; }
}

export class Modal {
  contentEl = { empty() {}, createEl() {}, createDiv() {} };
  constructor(public app: App) {}
  open(): void {}
  close(): void {}
}

export class ButtonComponent {}

export function setIcon(): void {}

export function normalizePath(path: string): string {
  return path;
}

export const Platform = { isDesktop: true, isMobile: false };
