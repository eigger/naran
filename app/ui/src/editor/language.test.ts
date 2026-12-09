// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { LanguageDescription } from "@codemirror/language";
import { CompareController } from "./compareController";
import { NO_DIFF_OPTIONS, diffLinesWith } from "./diffOptions";
import { SYNTAX_MAX_CHARS, SYNTAX_MAX_LINES, detectLanguage, exceedsSyntaxLimit, loadLanguage, shebangInterpreter } from "./language";

const name = (p: string, first = "") => detectLanguage(p, first)?.name ?? null;
const loadJs = async () => (await loadLanguage(detectLanguage("a.js")!))!;

describe("language detection", () => {
  it("picks the language from the file name", () => {
    expect(name("C:\\src\\main.rs")).toBe("Rust");
    expect(name("/home/a/app.tsx")).toBe("TSX");
    expect(name("a/b/style.css")).toBe("CSS");
    expect(name("index.html")).toBe("HTML");
    expect(name("data.json")).toBe("JSON");
    expect(name("README.md")).toBe("Markdown");
    expect(name("Dockerfile")).toBe("Dockerfile");
    expect(name("util.py")).toBe("Python");
  });

  it("returns null for plain or unknown files", () => {
    expect(name("notes.txt")).toBeNull();
    expect(name("LICENSE")).toBeNull();
    expect(name("archive.unknownext")).toBeNull();
  });

  it("falls back to the shebang only when the name says nothing", () => {
    expect(name("deploy", "#!/bin/bash")).toBe("Shell");
    expect(name("tool", "#!/usr/bin/env python3")).toBe("Python");
    expect(name("tool", "#!/usr/bin/env -S node --no-warnings")).toBe("JavaScript");
    expect(name("tool", "echo hi")).toBeNull();
    expect(name("main.rs", "#!/bin/bash")).toBe("Rust");
  });

  it("parses interpreters", () => {
    expect(shebangInterpreter("#!/usr/bin/env python3.11")).toBe("python");
    expect(shebangInterpreter("#! /bin/sh")).toBe("sh");
    expect(shebangInterpreter("#!/usr/bin/env")).toBeNull();
    expect(shebangInterpreter("// not a shebang")).toBeNull();
  });
});

describe("lazy loading", () => {
  it("loads a language only when asked, and only once per description", async () => {
    const js = await loadJs();
    const load = vi.fn(async () => js);
    const desc = LanguageDescription.of({ name: "Fake", extensions: ["fake"], load });
    expect(detectLanguage("x.fake", "", [desc])).toBe(desc);
    expect(load).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([loadLanguage(desc), loadLanguage(desc)]);
    expect(a).toBe(js);
    expect(b).toBe(js);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("turns a failed chunk load into plain text", async () => {
    const desc = LanguageDescription.of({
      name: "Broken",
      extensions: ["brk"],
      load: async () => {
        throw new Error("chunk");
      },
    });
    await expect(loadLanguage(desc)).resolves.toBeNull();
  });
});

describe("size safeguard", () => {
  it("switches off above the limits on either side", () => {
    const ok = { chars: 1000, lines: 10 };
    expect(exceedsSyntaxLimit(ok, ok)).toBe(false);
    expect(exceedsSyntaxLimit(ok, { chars: SYNTAX_MAX_CHARS + 1, lines: 1 })).toBe(true);
    expect(exceedsSyntaxLimit({ chars: 10, lines: SYNTAX_MAX_LINES + 1 }, ok)).toBe(true);
  });
});

describe("controller", () => {
  const make = () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const c = new CompareController(parent, { fontSize: 13, collapseMinLines: 8, dark: false, phrases: {}, onChange: () => {} });
    return { c, parent };
  };
  const styled = (parent: HTMLElement) => parent.querySelectorAll(".cm-line span[class]").length;
  const text = (n: number) => Array.from({ length: n }, (_, i) => `const x${i} = "v${i}"; // c`).join("\n");

  it("keeps the language across rebuilds (mode and option switches) and honors the toggle", async () => {
    const { c, parent } = make();
    const a = text(20);
    const b = a.replace("x3 =", "y3 =");
    const hunks = diffLinesWith(a, b, NO_DIFF_OPTIONS);
    c.build("split", a, b, hunks, true);
    const plain = styled(parent);
    c.setLanguage(await loadJs());
    const withSyntax = styled(parent);
    expect(withSyntax).toBeGreaterThan(plain);
    c.build("unified", a, b, hunks, false);
    expect(styled(parent)).toBeGreaterThan(0);
    c.setSyntax(false);
    expect(styled(parent)).toBeLessThan(withSyntax);
    c.build("split", a, b, hunks, false);
    expect(styled(parent)).toBe(plain);
    c.setSyntax(true);
    expect(styled(parent)).toBeGreaterThan(plain);
    c.destroy();
  });

  it("does not highlight, and reports it, when a document is too large", async () => {
    const { c } = make();
    c.setLanguage(await loadJs());
    const big = "a\n".repeat(SYNTAX_MAX_LINES + 5);
    c.build("unified", big, big, [], true);
    expect(c.syntaxDisabledBySize).toBe(true);
    c.build("unified", "a", "a", [], true);
    expect(c.syntaxDisabledBySize).toBe(false);
    c.destroy();
  });
});
