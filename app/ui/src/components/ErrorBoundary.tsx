import { Component, type ErrorInfo, type ReactNode } from "react";
import { useStore } from "../store";
import { resolveLang, translate } from "../i18n";

type Props = { children: ReactNode; tabId?: string };

/** React catches render and synchronous lifecycle/effect errors here, not asynchronous failures. */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("React view failed", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.tabId
      ? <TabFailure tabId={this.props.tabId} retry={() => this.setState({ failed: false })} />
      : <ShellFailure />;
  }
}

function TabFailure({ tabId, retry }: { tabId: string; retry: () => void }) {
  const t = useStore((s) => s.t);
  const dirty = useStore((s) => s.tabs.some((tab) => tab.id === tabId && tab.kind === "file" && tab.dirty));
  const isFile = useStore((s) => s.tabs.some((tab) => tab.id === tabId && tab.kind === "file"));
  const reopen = async () => {
    if (dirty && !(await useStore.getState().askConfirm(t("error.discardConfirm"), { safeDefault: true }))) return;
    useStore.getState().setDirty(tabId, false);
    retry();
  };
  return <div role="alert" style={{ padding: 24 }}>
    <p>{t("error.tab")}</p>
    <p>{t(isFile ? "error.reopenHint" : "error.folderHint")}</p>
    <button className="btn" onClick={() => void reopen()}>{t("error.reopen")}</button>
  </div>;
}

function ShellFailure() {
  // Do not depend on the store: it may itself be involved in the failure.
  return <div role="alert" style={{ padding: 24 }}>
    {translate(resolveLang("system"), "error.shell")}
  </div>;
}
