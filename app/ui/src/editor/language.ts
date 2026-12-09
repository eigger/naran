// Syntax highlighting: language detection and lazy loading.
//
// Languages come from `@codemirror/language-data`, whose descriptions are tiny and whose
// parsers are dynamic imports: a language is only downloaded when a file that needs it is
// opened (Vite splits each one into its own chunk). Highlighting is display only; it never
// touches the text or the diff.

import { HighlightStyle, LanguageDescription, type LanguageSupport } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tags as t } from "@lezer/highlight";

/** Above this many characters on either side, highlighting is switched off (see docs/06). */
export const SYNTAX_MAX_CHARS = 2_000_000;
/**
 * Above this many lines on either side, highlighting is switched off. Provisional: chosen
 * conservatively (30k lines parse in about 0.5s) because WebView2 has not been measured yet.
 */
export const SYNTAX_MAX_LINES = 30_000;

export interface SyntaxSize {
  chars: number;
  lines: number;
}

/** True when a document is too big to be highlighted without risking scroll and typing speed. */
export function exceedsSyntaxLimit(...sizes: SyntaxSize[]): boolean {
  return sizes.some((s) => s.chars > SYNTAX_MAX_CHARS || s.lines > SYNTAX_MAX_LINES);
}

/** Interpreter name in a shebang -> language name known to language-data. */
const SHEBANG_ALIASES = new Map<string, string>([["sh", "Shell"], ["bash", "Shell"], ["zsh", "Shell"], ["dash", "Shell"], ["ksh", "Shell"], ["node", "JavaScript"], ["deno", "TypeScript"], ["bun", "JavaScript"], ["python", "Python"], ["ruby", "Ruby"], ["perl", "Perl"], ["php", "PHP"], ["lua", "Lua"], ["pwsh", "PowerShell"], ["powershell", "PowerShell"]]);

/** Windows and tooling formats that language-data does not map: lowercase extension or file name -> language name. */
const EXTRA_MATCHES = new Map<string, string>([["csproj", "XML"], ["vbproj", "XML"], ["fsproj", "XML"], ["vcxproj", "XML"], ["props", "XML"], ["targets", "XML"], ["xaml", "XML"], ["config", "XML"], ["resx", "XML"], ["manifest", "XML"], ["nuspec", "XML"], ["plist", "XML"], ["wxs", "XML"], ["reg", "Properties files"], ["gitignore", "Properties files"], ["gitattributes", "Properties files"], ["editorconfig", "Properties files"], ["gitmodules", "Properties files"], ["dockerfile", "Dockerfile"], ["makefile", "Shell"], ["gnumakefile", "Shell"], ["mk", "Shell"]]);

const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1).replace(/\.exe$/i, "");

/** Interpreter in `#!/usr/bin/env -S node --flag` or `#!/bin/bash` (lowercase, `python3` -> `python`), or null. */
export function shebangInterpreter(firstLine: string): string | null {
  const m = /^#!\s*(\S+)(?:\s+(.*))?$/.exec(firstLine.trim());
  if (!m) return null;
  let name = baseName(m[1]);
  if (name === "env") {
    const args = (m[2] ?? "").split(/\s+/).filter((a) => a && !a.startsWith("-") && !a.includes("="));
    name = args[0] ? baseName(args[0]) : "";
  }
  name = name.toLowerCase();
  if (name.startsWith("python")) name = "python";
  return name || null;
}

/** Key into EXTRA_MATCHES for a lowercase file name (whole name first, then extension). */
function extraKey(lower: string): string | null {
  if (EXTRA_MATCHES.has(lower)) return lower;
  const ext = lower.slice(lower.lastIndexOf(".") + 1);
  return EXTRA_MATCHES.has(ext) ? ext : null;
}

/** Status bar label: the language name, plus the file kind when it is only approximated ("Makefile (Shell)"). */
export function languageLabel(path: string, desc: LanguageDescription): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const lower = name.toLowerCase();
  if (LanguageDescription.matchFilename(languages, name) || LanguageDescription.matchFilename(languages, lower)) return desc.name;
  const key = extraKey(lower);
  if (!key) return desc.name;
  return `${key === lower ? name : "." + key} (${desc.name})`;
}

/**
 * Picks a language for a file: by file name (extension or well-known names like `Dockerfile`),
 * then by the shebang of the first line. Returns null for plain text.
 */
export function detectLanguage(
  path: string,
  firstLine = "",
  available: readonly LanguageDescription[] = languages,
): LanguageDescription | null {
  const name = path.split(/[\\/]/).pop() ?? path;
  // File names are case-insensitive on Windows (FOO.CPP, Main.RS, README.MD), so retry in lowercase.
  const lower = name.toLowerCase();
  const byName = LanguageDescription.matchFilename(available, name) ?? LanguageDescription.matchFilename(available, lower);
  if (byName) return byName;
  const key = extraKey(lower);
  const extra = key ? EXTRA_MATCHES.get(key) : undefined;
  const byExtra = extra ? LanguageDescription.matchLanguageName(available, extra, false) : null;
  if (byExtra) return byExtra;
  const interpreter = shebangInterpreter(firstLine);
  const alias = interpreter ? SHEBANG_ALIASES.get(interpreter) : undefined;
  return alias ? (LanguageDescription.matchLanguageName(available, alias, false) ?? null) : null;
}

/** Loads a language (cached by CodeMirror); a failed load (missing chunk) yields null so the view stays plain. */
export async function loadLanguage(desc: LanguageDescription): Promise<LanguageSupport | null> {
  try {
    return await desc.load();
  } catch {
    return null;
  }
}

/**
 * Token colors, all through CSS variables (`--syn-*` in tokens.css) so light and dark follow the
 * app theme without rebuilding the editor. Only the text color and font style are set, so the
 * line and word backgrounds of the diff stay untouched.
 */
export const syntaxStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: "var(--syn-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character, t.attributeValue], color: "var(--syn-string)" },
  { tag: [t.number, t.bool, t.null, t.atom, t.literal, t.unit, t.color], color: "var(--syn-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName), t.labelName], color: "var(--syn-function)" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.variableName)], color: "var(--syn-type)" },
  { tag: [t.propertyName, t.attributeName, t.definition(t.propertyName)], color: "var(--syn-property)" },
  { tag: [t.tagName, t.angleBracket], color: "var(--syn-tag)" },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: "var(--syn-punct)" },
  { tag: [t.meta, t.processingInstruction, t.documentMeta, t.annotation], color: "var(--syn-meta)" },
  { tag: t.heading, color: "var(--syn-property)", fontWeight: "bold" },
  { tag: t.strong, fontWeight: "bold" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--syn-property)", textDecoration: "underline" },
  { tag: t.inserted, color: "var(--syn-tag)" },
  { tag: t.deleted, color: "var(--syn-keyword)" },
  { tag: t.invalid, color: "var(--danger)" },
]);
