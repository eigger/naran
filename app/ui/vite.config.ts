import { defineConfig } from "vitest/config";
import { searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    fs: { allow: [searchForWorkspaceRoot("."), "../../crates/naran-core/src/filter-presets.json"] },
  },
  build: { target: "chrome120", sourcemap: false },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
