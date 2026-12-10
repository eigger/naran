import { describe, expect, it } from "vitest";
import { basename, formatSize, joinPath, relativeTime, shortenPath, splitPath } from "./util";

describe("util", () => {
  it("basename handles both separators and trailing slashes", () => {
    expect(basename("C:\\a\\b.txt")).toBe("b.txt");
    expect(basename("C:\\a\\dir\\")).toBe("dir");
    expect(basename("/x/y")).toBe("y");
  });
  it("splitPath separates directory and file name", () => {
    expect(splitPath("C:\\a\\b\\file.txt")).toEqual({ dir: "C:\\a\\b\\", name: "file.txt" });
    expect(splitPath("/home/user/notes.md")).toEqual({ dir: "/home/user/", name: "notes.md" });
    expect(splitPath("/file.txt")).toEqual({ dir: "/", name: "file.txt" });
    expect(splitPath("C:\\file.txt")).toEqual({ dir: "C:\\", name: "file.txt" });
    expect(splitPath("C:\\a/b\\file.txt")).toEqual({ dir: "C:\\a/b\\", name: "file.txt" });
    expect(splitPath("file.txt")).toEqual({ dir: "", name: "file.txt" });
    expect(splitPath("C:\\a\\dir\\")).toEqual({ dir: "C:\\a\\", name: "dir" });
    expect(splitPath("/")).toEqual({ dir: "", name: "/" });
    expect(splitPath("")).toEqual({ dir: "", name: "" });
  });
  it("joinPath follows the root separator", () => {
    expect(joinPath("C:\\a", "b/c.txt")).toBe("C:\\a\\b\\c.txt");
  });
  it("formatSize", () => {
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(1536)).toBe("1.5 KB");
  });
});

describe("recent helpers", () => {
  it("shortenPath keeps short paths and trims the middle of long ones", () => {
    expect(shortenPath("C:\\a\\b.txt")).toBe("C:\\a\\b.txt");
    const long = "C:\\Users\\someone\\Documents\\projects\\naran\\src\\components\\deep\\file.txt";
    const out = shortenPath(long, 40);
    expect(out.startsWith("C:\\…\\")).toBe(true);
    expect(out.endsWith("\\file.txt")).toBe(true);
    expect(out.length).toBeLessThan(long.length);
    expect(shortenPath("/home/u/a/b/c/d/e/f/g/h/i/j/k/file.txt", 24)).toBe("/home/…/i/j/k/file.txt");
  });
  it("relativeTime picks a sensible unit", () => {
    const now = 1_000_000_000_000;
    expect(relativeTime(now - 10_000, now, "en")).toBe("now");
    expect(relativeTime(now - 5 * 60_000, now, "en")).toBe("5 minutes ago");
    expect(relativeTime(now - 3 * 3600_000, now, "en")).toBe("3 hours ago");
    expect(relativeTime(now - 86400_000, now, "en")).toBe("yesterday");
    expect(relativeTime(now + 3600_000, now, "en")).toBe("now");
    expect(relativeTime(now - 3 * 86400_000, now, "ko")).toBe("3일 전");
  });
});
