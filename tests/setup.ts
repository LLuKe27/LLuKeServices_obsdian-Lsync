/**
 * The plugin uses `window.*` timers (Obsidian's popout-window guidance), so the
 * node test environment needs a `window` object to exist.
 */
const globals = globalThis as unknown as { window?: typeof globalThis };
if (typeof globals.window === "undefined") {
  globals.window = globalThis;
}

export {};
