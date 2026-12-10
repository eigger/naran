import { afterEach, describe, expect, it } from "vitest";
import { NO_DIFF_OPTIONS } from "./editor/diffOptions";
import { useStore } from "./store";

afterEach(() => {
  useStore.setState({ tabs: [], activeId: "" });
});

describe("swapTabSides", () => {
  it("swaps left and right paths across welcome, file, and folder tabs without touching siblings", () => {
    useStore.setState({
      tabs: [
        { id: "w", kind: "welcome", left: "C:\\a", right: "C:\\b" },
        { id: "f", kind: "file", left: "C:\\left.txt", right: "C:\\right.txt", dirty: true, mode: "split", options: NO_DIFF_OPTIONS },
        { id: "d", kind: "folder", left: "/dir/a", right: "/dir/b" },
      ],
      activeId: "w",
    });

    useStore.getState().swapTabSides("w");
    expect(useStore.getState().tabs[0]).toMatchObject({ left: "C:\\b", right: "C:\\a" });
    expect(useStore.getState().tabs[1]).toMatchObject({ left: "C:\\left.txt", right: "C:\\right.txt", dirty: true });

    useStore.getState().swapTabSides("f");
    expect(useStore.getState().tabs[1]).toMatchObject({ left: "C:\\right.txt", right: "C:\\left.txt", dirty: false });

    useStore.getState().swapTabSides("d");
    expect(useStore.getState().tabs[2]).toMatchObject({ left: "/dir/b", right: "/dir/a" });
  });
});
