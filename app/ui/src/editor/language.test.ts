// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { LanguageDescription } from "@codemirror/language";
import { CompareController } from "./compareController";
import { NO_DIFF_OPTIONS, diffLinesWith } from "./diffOptions";
import { SYNTAX_MAX_CHARS, SYNTAX_MAX_LINES, detectLanguage, exceedsSyntaxLimit, languageLabel, loadLanguage, shebangInterpreter } from "./language";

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

  it("ignores case (Windows file names)", () => {
    expect(name("MAIN.RS")).toBe("Rust");
    expect(name("FOO.CPP")).toBe("C++");
    expect(name("README.MD")).toBe("Markdown");
    expect(name("dockerfile")).toBe("Dockerfile");
  });

  it("maps common Windows and tooling formats", () => {
    expect(name("App.csproj")).toBe("XML");
    expect(name("MainWindow.XAML")).toBe("XML");
    expect(name("web.config")).toBe("XML");
    expect(name("settings.reg")).toBe("Properties files");
    expect(name(".gitignore")).toBe("Properties files");
    expect(name("Makefile")).toBe("Shell");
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

  it("is not fooled by names that exist on Object.prototype", () => {
    for (const n of ["constructor", "x.constructor", "__proto__", "toString", "a.hasOwnProperty", "valueOf"]) {
      expect(() => detectLanguage(n)).not.toThrow();
      expect(name(n)).toBeNull();
    }
    expect(() => detectLanguage("tool", "#!/usr/bin/env constructor")).not.toThrow();
    expect(name("tool", "#!/usr/bin/env constructor")).toBeNull();
    expect(name("tool", "#!/usr/bin/env __proto__")).toBeNull();
  });

  it("labels approximated formats with the file kind", () => {
    expect(languageLabel("src/Makefile", detectLanguage("Makefile")!)).toBe("Makefile (Shell)");
    expect(languageLabel("App.csproj", detectLanguage("App.csproj")!)).toBe(".csproj (XML)");
    expect(languageLabel("a/main.RS", detectLanguage("main.RS")!)).toBe("Rust");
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
    const js = await loadJs();
    c.setLanguages(js, js);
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

  it("colors each pane with its own language", async () => {
    const { c, parent } = make();
    const rs = (await loadLanguage(detectLanguage("a.rs")!))!;
    const a = 'let x = 1; // c\nfn y() {}';
    const b = 'const x = 1; // c\nfn y() {}';
    c.build("split", a, b, diffLinesWith(a, b, NO_DIFF_OPTIONS), true);
    const count = (cls: string) => parent.querySelectorAll(`${cls} .cm-line span[class]`).length;
    const [plainA, plainB] = [count(".cm-merge-a"), count(".cm-merge-b")];
    c.setLanguages(rs, null);
    expect(count(".cm-merge-a")).toBeGreaterThan(plainA);
    expect(count(".cm-merge-b")).toBe(plainB);
    c.destroy();
  });

  it("colors deleted lines of the unified view when the language arrives late and when it is switched off", async () => {
    const { c, parent } = make();
    const a = "const a = 1;\nconst gone = 2;\nconst c = 3;";
    const b = "const a = 1;\nconst c = 3;";
    c.build("unified", a, b, diffLinesWith(a, b, NO_DIFF_OPTIONS), true);
    const deleted = () => parent.querySelectorAll(".cm-deletedChunk span[class]").length;
    const plain = deleted();
    c.setLanguages(null, await loadJs());
    const colored = deleted();
    expect(colored).toBeGreaterThan(plain);
    c.setSyntax(false);
    expect(deleted()).toBe(plain);
    c.setSyntax(true);
    expect(deleted()).toBe(colored);
    c.destroy();
  });

  it("does not rebuild the unified view when the effective language does not change", async () => {
    const { c, parent } = make();
    const a = "const a = 1;\nconst gone = 2;\nconst c = 3;";
    const b = "const a = 1;\nconst c = 3;";
    c.build("unified", a, b, diffLinesWith(a, b, NO_DIFF_OPTIONS), true);
    const widget = () => parent.querySelector(".cm-deletedChunk");
    const before = widget()!;
    c.setSyntax(false); // no language yet: nothing in effect changes
    c.setSyntax(true);
    c.setLanguages(null, null);
    expect(widget()).toBe(before);
    const js = await loadJs();
    c.setLanguages(js, js); // right side changes: rebuild
    const colored = widget()!;
    expect(colored).not.toBe(before);
    c.setLanguages(null, js); // only the (unused) left side changes: no rebuild
    expect(widget()).toBe(colored);
    c.destroy();
  });

  it("does not highlight, and reports it, when a document is too large", async () => {
    const { c } = make();
    c.setLanguages(await loadJs(), await loadJs());
    const big = "a\n".repeat(SYNTAX_MAX_LINES + 5);
    c.build("unified", big, big, [], true);
    expect(c.syntaxDisabledBySize).toBe(true);
    c.build("unified", "a", "a", [], true);
    expect(c.syntaxDisabledBySize).toBe(false);
    c.destroy();
  });
});
