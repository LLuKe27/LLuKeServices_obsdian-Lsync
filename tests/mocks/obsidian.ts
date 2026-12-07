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

export class MockClassList {
  private readonly tokens = new Set<string>();

  add(...classes: string[]): void {
    for (const cls of classes) {
      for (const token of cls.split(/\s+/)) {
        if (token) {
          this.tokens.add(token);
        }
      }
    }
  }

  remove(...classes: string[]): void {
    for (const cls of classes) {
      for (const token of cls.split(/\s+/)) {
        if (token) {
          this.tokens.delete(token);
        }
      }
    }
  }

  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(token)) {
        this.tokens.delete(token);
        return false;
      }
      this.tokens.add(token);
      return true;
    }
    if (force) {
      this.tokens.add(token);
      return true;
    }
    this.tokens.delete(token);
    return false;
  }

  contains(token: string): boolean {
    return this.tokens.has(token);
  }

  values(): IterableIterator<string> {
    return this.tokens.values();
  }

  [Symbol.iterator](): IterableIterator<string> {
    return this.tokens.values();
  }

  toString(): string {
    return Array.from(this.tokens).join(" ");
  }
}

export interface MockDomElementInfo {
  cls?: string | string[];
  text?: string;
  attr?: Record<string, string | number | boolean | null>;
  title?: string;
  value?: string;
  type?: string;
  prepend?: boolean;
  placeholder?: string;
  href?: string;
}

export class MockElement {
  readonly tagName: string;
  readonly children: MockElement[] = [];
  readonly classList = new MockClassList();
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  parentElement: MockElement | null = null;
  type = "";
  value = "";
  placeholder = "";
  disabled = false;
  checked = false;
  autocomplete = "";
  private ownText = "";
  private readonly listeners = new Map<string, Array<(ev?: unknown) => unknown>>();

  constructor(tagName = "div") {
    this.tagName = tagName.toLowerCase();
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this.ownText;
    }
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    this.children.length = 0;
    this.ownText = value;
  }

  getText(): string {
    return this.textContent;
  }

  setText(val: string): void {
    this.textContent = val;
  }

  empty(): void {
    this.children.length = 0;
    this.ownText = "";
  }

  createEl(
    tag: string,
    o?: MockDomElementInfo | string,
    callback?: (el: MockElement) => void,
  ): MockElement {
    const el = new MockElement(tag);
    let prepend = false;

    if (typeof o === "string") {
      el.addClass(o);
    } else if (o) {
      if (o.cls) {
        if (Array.isArray(o.cls)) {
          el.addClasses(o.cls);
        } else {
          el.addClass(o.cls);
        }
      }
      if (o.text !== undefined) {
        el.setText(o.text);
      }
      if (o.attr) {
        el.setAttrs(o.attr);
      }
      if (o.title !== undefined) {
        el.setAttribute("title", o.title);
      }
      if (o.type !== undefined) {
        el.type = o.type;
        el.setAttribute("type", o.type);
      }
      if (o.value !== undefined) {
        el.value = o.value;
      }
      if (o.placeholder !== undefined) {
        el.placeholder = o.placeholder;
        el.setAttribute("placeholder", o.placeholder);
      }
      if (o.href !== undefined) {
        el.setAttribute("href", o.href);
      }
      prepend = Boolean(o.prepend);
    }

    el.parentElement = this;
    if (callback) {
      callback(el);
    }
    if (prepend) {
      this.children.unshift(el);
    } else {
      this.children.push(el);
    }
    return el;
  }

  createDiv(o?: MockDomElementInfo | string, callback?: (el: MockElement) => void): MockElement {
    return this.createEl("div", o, callback);
  }

  createSpan(o?: MockDomElementInfo | string, callback?: (el: MockElement) => void): MockElement {
    return this.createEl("span", o, callback);
  }

  addClass(...classes: string[]): void {
    this.classList.add(...classes);
  }

  addClasses(classes: string[]): void {
    this.classList.add(...classes);
  }

  removeClass(...classes: string[]): void {
    this.classList.remove(...classes);
  }

  removeClasses(classes: string[]): void {
    this.classList.remove(...classes);
  }

  toggleClass(classes: string | string[], value: boolean): void {
    const list = Array.isArray(classes) ? classes : [classes];
    for (const cls of list) {
      for (const token of cls.split(/\s+/)) {
        if (token) {
          this.classList.toggle(token, value);
        }
      }
    }
  }

  hasClass(cls: string): boolean {
    return this.classList.contains(cls);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "type") {
      this.type = value;
    } else if (name === "placeholder") {
      this.placeholder = value;
    } else if (name === "disabled") {
      this.disabled = true;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttr(name: string, value: string | number | boolean | null): void {
    if (value === null || value === false) {
      this.attributes.delete(name);
      if (name === "disabled") {
        this.disabled = false;
      }
      return;
    }
    this.setAttribute(name, value === true ? "" : String(value));
  }

  setAttrs(attrs: Record<string, string | number | boolean | null>): void {
    for (const [key, val] of Object.entries(attrs)) {
      this.setAttr(key, val);
    }
  }

  getAttr(name: string): string | null {
    return this.getAttribute(name);
  }

  setCssStyles(styles: Record<string, string>): void {
    Object.assign(this.style, styles);
  }

  setCssProps(props: Record<string, string>): void {
    Object.assign(this.style, props);
  }

  onClickEvent(cb: (ev?: unknown) => unknown): void {
    this.addEventListener("click", cb);
  }

  addEventListener(type: string, cb: (ev?: unknown) => unknown): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  dispatchEvent(type: string, event: unknown = { type, target: this }): void {
    const list = this.listeners.get(type) ?? [];
    for (const cb of [...list]) {
      cb(event);
    }
  }

  click(): void {
    if (this.disabled) {
      return;
    }
    this.dispatchEvent("click", { type: "click", target: this });
  }

  matchesSelector(selector: string): boolean {
    const trimmed = selector.trim();
    if (!trimmed) {
      return false;
    }
    const parts = trimmed.split(".");
    const tag = parts[0];
    const classes = parts.slice(1);
    if (tag && this.tagName !== tag.toLowerCase()) {
      return false;
    }
    return classes.every((cls) => this.hasClass(cls));
  }

  findAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    for (const child of this.children) {
      if (child.matchesSelector(selector)) {
        results.push(child);
      }
      results.push(...child.findAll(selector));
    }
    return results;
  }

  find(selector: string): MockElement | null {
    for (const child of this.children) {
      if (child.matchesSelector(selector)) {
        return child;
      }
      const nested = child.find(selector);
      if (nested) {
        return nested;
      }
    }
    return null;
  }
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

export class TFile extends TAbstractFile {
  stat = { ctime: 0, mtime: 0, size: 0 };
  basename = "";
  extension = "";
}

export class TFolder extends TAbstractFile {}

export class Vault {
  configDir = ".obsidian";
  adapter: DataAdapter = new DataAdapter();
  getFiles(): TFile[] {
    return [];
  }
}

export class App {
  vault: Vault = new Vault();
  workspace: { onLayoutReady: (cb: () => void) => void } = {
    onLayoutReady: () => {},
  };
}

export class DataAdapter {}

export class FileSystemAdapter extends DataAdapter {
  getBasePath(): string {
    return "";
  }
}

export interface Command {
  id: string;
  name: string;
  callback?: () => unknown;
  [key: string]: unknown;
}

export class Plugin {
  readonly __commands: Command[] = [];
  readonly __ribbonIcons: Array<{
    icon: string;
    title: string;
    callback: (evt: unknown) => unknown;
    el: MockElement;
  }> = [];
  readonly __settingTabs: PluginSettingTab[] = [];
  readonly __statusBarItems: MockElement[] = [];
  readonly __registeredIntervals: number[] = [];
  __data: unknown = null;

  constructor(public app: App, public manifest: unknown) {}

  addStatusBarItem(): MockElement {
    const el = new MockElement("div");
    this.__statusBarItems.push(el);
    return el;
  }

  addRibbonIcon(icon: string, title: string, callback: (evt: unknown) => unknown): MockElement {
    const el = new MockElement("div");
    el.addClass("clickable-icon");
    el.setAttribute("aria-label", title);
    el.onClickEvent((evt) => callback(evt));
    this.__ribbonIcons.push({ icon, title, callback, el });
    return el;
  }

  addCommand(command: Command): Command {
    this.__commands.push(command);
    return command;
  }

  addSettingTab(settingTab: PluginSettingTab): void {
    this.__settingTabs.push(settingTab);
  }

  registerInterval(id: number): number {
    this.__registeredIntervals.push(id);
    return id;
  }

  registerEvent(): void {}

  registerDomEvent(): void {}

  async loadData(): Promise<unknown> {
    return this.__data;
  }

  async saveData(data: unknown): Promise<void> {
    this.__data = data;
  }
}

export class PluginSettingTab {
  containerEl = new MockElement("div");
  constructor(public app: App, public plugin: unknown) {}
  display(): void {}
  hide(): void {}
}

export class ButtonComponent {
  buttonEl: MockElement;
  private clickCb: ((evt?: unknown) => unknown) | null = null;

  constructor(containerEl: MockElement = new MockElement("div")) {
    this.buttonEl = containerEl.createEl("button");
    this.buttonEl.onClickEvent((evt) => {
      if (!this.buttonEl.disabled && this.clickCb) {
        return this.clickCb(evt);
      }
      return undefined;
    });
  }

  setDisabled(disabled: boolean): this {
    this.buttonEl.disabled = disabled;
    if (disabled) {
      this.buttonEl.setAttribute("disabled", "true");
    } else {
      this.buttonEl.setAttr("disabled", null);
    }
    return this;
  }

  setCta(): this {
    this.buttonEl.addClass("mod-cta");
    return this;
  }

  removeCta(): this {
    this.buttonEl.removeClass("mod-cta");
    return this;
  }

  setWarning(): this {
    this.buttonEl.addClass("mod-warning");
    return this;
  }

  setDestructive(): this {
    this.buttonEl.addClass("mod-warning");
    return this;
  }

  setTooltip(tooltip: string): this {
    this.buttonEl.setAttribute("aria-label", tooltip);
    return this;
  }

  setButtonText(name: string): this {
    this.buttonEl.setText(name);
    return this;
  }

  setIcon(icon: string): this {
    this.buttonEl.setAttribute("data-icon", icon);
    return this;
  }

  setClass(cls: string): this {
    this.buttonEl.addClass(cls);
    return this;
  }

  onClick(callback: (evt?: unknown) => unknown): this {
    this.clickCb = callback;
    return this;
  }

  click(): unknown {
    if (this.buttonEl.disabled || !this.clickCb) {
      return undefined;
    }
    return this.clickCb({ type: "click", target: this.buttonEl });
  }
}

export class TextComponent {
  inputEl: MockElement;
  private changeCb: ((value: string) => unknown) | null = null;

  constructor(containerEl: MockElement = new MockElement("div")) {
    this.inputEl = containerEl.createEl("input", { type: "text" });
  }

  setDisabled(disabled: boolean): this {
    this.inputEl.disabled = disabled;
    return this;
  }

  getValue(): string {
    return this.inputEl.value;
  }

  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }

  setPlaceholder(placeholder: string): this {
    this.inputEl.placeholder = placeholder;
    this.inputEl.setAttribute("placeholder", placeholder);
    return this;
  }

  onChange(callback: (value: string) => unknown): this {
    this.changeCb = callback;
    return this;
  }

  onChanged(): void {
    this.changeCb?.(this.inputEl.value);
  }

  triggerChange(value: string): unknown {
    this.inputEl.value = value;
    return this.changeCb?.(value);
  }
}

export class TextAreaComponent {
  inputEl: MockElement;
  private changeCb: ((value: string) => unknown) | null = null;

  constructor(containerEl: MockElement = new MockElement("div")) {
    this.inputEl = containerEl.createEl("textarea");
  }

  setDisabled(disabled: boolean): this {
    this.inputEl.disabled = disabled;
    return this;
  }

  getValue(): string {
    return this.inputEl.value;
  }

  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }

  setPlaceholder(placeholder: string): this {
    this.inputEl.placeholder = placeholder;
    this.inputEl.setAttribute("placeholder", placeholder);
    return this;
  }

  onChange(callback: (value: string) => unknown): this {
    this.changeCb = callback;
    return this;
  }

  onChanged(): void {
    this.changeCb?.(this.inputEl.value);
  }

  triggerChange(value: string): unknown {
    this.inputEl.value = value;
    return this.changeCb?.(value);
  }
}

export class ToggleComponent {
  toggleEl: MockElement;
  private value = false;
  private disabled = false;
  private changeCb: ((value: boolean) => unknown) | null = null;

  constructor(containerEl: MockElement = new MockElement("div")) {
    this.toggleEl = containerEl.createDiv({ cls: "checkbox-container" });
    this.toggleEl.onClickEvent(() => this.onClick());
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    this.toggleEl.toggleClass("is-disabled", disabled);
    return this;
  }

  getValue(): boolean {
    return this.value;
  }

  setValue(on: boolean): this {
    this.value = on;
    this.toggleEl.checked = on;
    this.toggleEl.toggleClass("is-enabled", on);
    return this;
  }

  setTooltip(tooltip: string): this {
    this.toggleEl.setAttribute("aria-label", tooltip);
    return this;
  }

  onChange(callback: (value: boolean) => unknown): this {
    this.changeCb = callback;
    return this;
  }

  onClick(): void {
    if (this.disabled) {
      return;
    }
    this.setValue(!this.value);
    this.changeCb?.(this.value);
  }

  triggerChange(value: boolean): unknown {
    this.setValue(value);
    return this.changeCb?.(value);
  }
}

export class Setting {
  static __instances: Setting[] = [];

  settingEl = new MockElement("div");
  infoEl: MockElement;
  nameEl: MockElement;
  descEl: MockElement;
  controlEl: MockElement;
  components: Array<TextComponent | TextAreaComponent | ToggleComponent | ButtonComponent> = [];
  textComponents: TextComponent[] = [];
  textAreaComponents: TextAreaComponent[] = [];
  toggleComponents: ToggleComponent[] = [];
  buttonComponents: ButtonComponent[] = [];

  constructor(public containerEl: unknown) {
    this.settingEl.addClass("setting-item");
    this.infoEl = this.settingEl.createDiv({ cls: "setting-item-info" });
    this.nameEl = this.infoEl.createDiv({ cls: "setting-item-name" });
    this.descEl = this.infoEl.createDiv({ cls: "setting-item-description" });
    this.controlEl = this.settingEl.createDiv({ cls: "setting-item-control" });

    if (containerEl instanceof MockElement) {
      containerEl.children.push(this.settingEl);
      this.settingEl.parentElement = containerEl;
    }
    Setting.__instances.push(this);
  }

  setName(name: string): this {
    this.nameEl.setText(name);
    return this;
  }

  setDesc(desc: string): this {
    this.descEl.setText(desc);
    return this;
  }

  setClass(cls: string): this {
    this.settingEl.addClass(cls);
    return this;
  }

  setTooltip(tooltip: string): this {
    this.nameEl.setAttribute("aria-label", tooltip);
    return this;
  }

  setHeading(): this {
    this.settingEl.addClass("setting-item-heading");
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.settingEl.toggleClass("is-disabled", disabled);
    return this;
  }

  addButton(cb?: (component: ButtonComponent) => unknown): this {
    const comp = new ButtonComponent(this.controlEl);
    this.components.push(comp);
    this.buttonComponents.push(comp);
    cb?.(comp);
    return this;
  }

  addToggle(cb?: (component: ToggleComponent) => unknown): this {
    const comp = new ToggleComponent(this.controlEl);
    this.components.push(comp);
    this.toggleComponents.push(comp);
    cb?.(comp);
    return this;
  }

  addSlider(): this {
    return this;
  }

  addTextArea(cb?: (component: TextAreaComponent) => unknown): this {
    const comp = new TextAreaComponent(this.controlEl);
    this.components.push(comp);
    this.textAreaComponents.push(comp);
    cb?.(comp);
    return this;
  }

  addText(cb?: (component: TextComponent) => unknown): this {
    const comp = new TextComponent(this.controlEl);
    this.components.push(comp);
    this.textComponents.push(comp);
    cb?.(comp);
    return this;
  }

  addDropdown(): this {
    return this;
  }
}

export class Modal {
  static __openedModals: Modal[] = [];

  containerEl = new MockElement("div");
  modalEl = new MockElement("div");
  titleEl = new MockElement("div");
  contentEl = new MockElement("div");

  constructor(public app: App) {}

  open(): void {
    Modal.__openedModals.push(this);
    this.onOpen();
  }

  close(): void {
    this.onClose();
  }

  onOpen(): void {}

  onClose(): void {}
}

export function setIcon(): void {}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}

export const Platform = { isDesktop: true, isMobile: false };

export function __resetObsidian(): void {
  handler = null;
  __notices.length = 0;
  Setting.__instances.length = 0;
  Modal.__openedModals.length = 0;
  Platform.isDesktop = true;
  Platform.isMobile = false;
}
