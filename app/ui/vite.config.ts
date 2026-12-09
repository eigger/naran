import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: { target: "chrome120", sourcemap: false },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
