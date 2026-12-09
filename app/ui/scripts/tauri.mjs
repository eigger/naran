// Runs the Tauri CLI with src-tauri as the working directory, so `npm run tauri` works from app/ui.
// Relative --config paths are resolved against the original working directory first.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if ((args[i] === "--config" || args[i] === "-c") && args[i + 1] && !args[i + 1].trim().startsWith("{")) {
    args[i + 1] = path.resolve(process.cwd(), args[i + 1]);
  }
}
const r = spawnSync(process.execPath, [cli, ...args], {
  cwd: path.resolve(here, "../../src-tauri"),
  stdio: "inherit",
});
process.exit(r.status ?? 1);
