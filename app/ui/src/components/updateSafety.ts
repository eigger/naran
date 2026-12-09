import { anySaving, isDirtyFileTab, useStore } from "../store";

export function hasPendingEdits(): boolean {
  const { tabs, dialog } = useStore.getState();
  return anySaving()
    || dialog?.kind === "dirty"
    || dialog?.kind === "confirm"
    || tabs.some((tab) => isDirtyFileTab(tab) || (tab.kind === "file" && tab.dirty));
}
