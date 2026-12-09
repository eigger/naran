import { NO_DIFF_OPTIONS } from "../editor/diffOptions";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { fileTabHandles, useStore } from "../store";
import { api } from "../ipc/api";
import { installUpdate, startUpdateCheck } from "./UpdateSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../ipc/api", () => ({ inTauri: true, api: { setSettings: vi.fn() } }));

describe("update safety", () => {
  const clean = { id: "a", kind: "file" as const, left: "a", right: "b", dirty: false, mode: "split" as const, options: NO_DIFF_OPTIONS };
  const mockedInvoke = vi.mocked(invoke);

  beforeEach(async () => {
    fileTabHandles.clear();
    useStore.setState({ tabs: [clean] });
    mockedInvoke.mockReset().mockResolvedValueOnce("1.1.0");
    await startUpdateCheck(true);
    mockedInvoke.mockClear();
  });

  it("skips download when a file tab has unsaved edits", async () => {
    useStore.setState({ tabs: [clean, { ...clean, id: "b", dirty: true }] });
    await installUpdate();
    expect(mockedInvoke).not.toHaveBeenCalled();
  });

  it("skips installation when edits appear during a download", async () => {
    mockedInvoke.mockImplementationOnce(async () => {
      useStore.getState().setDirty(clean.id, true);
      return true;
    });
    await installUpdate();
    expect(mockedInvoke.mock.calls).toEqual([["download_update"]]);
  });

  it("blocks on a live edit or save before the tab store updates", async () => {
    let saving = false;
    fileTabHandles.set(clean.id, {
      save: async () => true,
      isDirty: () => !saving,
      isSaving: () => saving,
    });
    await installUpdate();
    saving = true;
    await installUpdate();
    expect(mockedInvoke).not.toHaveBeenCalled();
  });

  it("waits for pending settings writes before starting the installer", async () => {
    let finishWrite!: () => void;
    vi.mocked(api.setSettings).mockImplementationOnce(() => new Promise((resolve) => {
      finishWrite = () => resolve(useStore.getState().settings);
    }));
    const savingSettings = useStore.getState().updateSettings({ autoCheckUpdates: false });
    mockedInvoke.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const installing = installUpdate();
    await Promise.resolve();
    expect(mockedInvoke.mock.calls).toEqual([["download_update"]]);
    finishWrite();
    await Promise.all([savingSettings, installing]);
    expect(mockedInvoke.mock.calls).toEqual([["download_update"], ["install_update"]]);
  });

  it("can retry after another window blocks installation and rejects re-entry", async () => {
    mockedInvoke.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await Promise.all([installUpdate(), installUpdate(), startUpdateCheck(true)]);
    expect(mockedInvoke.mock.calls).toEqual([["download_update"], ["install_update"]]);

    mockedInvoke.mockClear().mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    await installUpdate();
    expect(mockedInvoke.mock.calls).toEqual([["download_update"], ["install_update"]]);
  });
});
