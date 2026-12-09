import { describe, expect, it } from "vitest";
import { resolveLang, translate } from "./i18n";

describe("i18n", () => {
  it("follows the system language by default", () => {
    expect(resolveLang("system", "ko-KR")).toBe("ko");
    expect(resolveLang("system", "en-US")).toBe("en");
    expect(resolveLang("en", "ko-KR")).toBe("en");
  });
  it("interpolates parameters", () => {
    expect(translate("en", "toolbar.diffCount", { cur: 2, total: 4 })).toBe("Difference 2/4");
  });
});
