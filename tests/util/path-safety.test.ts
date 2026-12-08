import { describe, expect, it } from "vitest";
import { findUnsafePaths } from "../../src/util/path-safety";

describe("findUnsafePaths", () => {
  it("returns an empty array for cross-platform safe vault paths", () => {
    expect(
      findUnsafePaths([
        "Notas/Projeto Final/Café 2026.md",
        ".obsidian/app.json",
        "Anexos/diagrama-1.png",
      ]),
    ).toEqual([]);
  });

  it("detects case collisions, Windows-invalid names/characters, and non-NFC paths", () => {
    const unsafe = findUnsafePaths([
      "Note.md",
      "note.md",
      "bad:name.md",
      "CON.md",
      "trailing-dot.",
      "Cafe\u0301.md",
    ]);

    expect(unsafe).toEqual([
      { path: "Note.md", kind: "case-collision", detail: "collides with note.md" },
      { path: "note.md", kind: "case-collision", detail: "collides with Note.md" },
      { path: "bad:name.md", kind: "windows-invalid", detail: 'illegal character in "bad:name.md"' },
      { path: "CON.md", kind: "windows-invalid", detail: '"CON.md" is a reserved Windows name' },
      {
        path: "trailing-dot.",
        kind: "windows-invalid",
        detail: '"trailing-dot." ends with a dot or space',
      },
      { path: "Cafe\u0301.md", kind: "non-nfc", detail: "filename is not NFC-normalised" },
    ]);
  });

  it("flags dot segments, traversal segments, empty segments, and backslashes as windows-invalid", () => {
    const invalidPaths = [
      "../evil.md",
      "a/../evil.md",
      "a/./b.md",
      "./b.md",
      "/leading.md",
      "trailing/",
      "a//b.md",
      "",
      "..\\evil.md",
    ];

    const unsafe = findUnsafePaths(invalidPaths);

    for (const p of invalidPaths) {
      const match = unsafe.find((item) => item.path === p);
      expect(match).toBeDefined();
      expect(match?.kind).toBe("windows-invalid");
      if (!p.includes("\\")) {
        expect(match?.detail).toBe("invalid path segment");
      }
    }
  });
});
