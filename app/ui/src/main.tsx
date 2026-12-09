import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/global.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";

createRoot(document.getElementById("root")!).render(
  // StrictMode is intentionally off: file tabs own imperative CodeMirror instances and
  // folder tabs own backend jobs, which must not be started twice in development.
  <ErrorBoundary><App /></ErrorBoundary>,
);
void StrictMode;
