import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The style diff renders the layout-audit harness twice (stage 76 styles vs the
// working tree). It is not part of `npm run check`.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    include: ["tests/layout/style-diff.ts"],
    testTimeout: 30 * 60 * 1000,
    hookTimeout: 60_000,
  },
});
