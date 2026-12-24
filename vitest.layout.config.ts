import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The layout audit runs a real Vite page in Chromium through Playwright. Its Vite server
// is started by the test itself; this config only selects the node environment.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    include: ["tests/layout/layout.test.ts"],
    testTimeout: 300_000,
    hookTimeout: 120_000,
  },
});
