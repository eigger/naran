import { describe, expect, it } from "vitest";
import { basename, formatSize, joinPath } from "./util";

describe("util", () => {
  it("basename handles both separators and trailing slashes", () => {
    expect(basename("C:\\a\\b.txt")).toBe("b.txt");
    expect(basename("C:\\a\\dir\\")).toBe("dir");
    expect(basename("/x/y")).toBe("y");
  });
  it("joinPath follows the root separator", () => {
    expect(joinPath("C:\\a", "b/c.txt")).toBe("C:\\a\\b\\c.txt");
  });
  it("formatSize", () => {
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(1536)).toBe("1.5 KB");
  });
});
