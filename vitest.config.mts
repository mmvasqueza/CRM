import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit + integration tests (constitution P7). CI asserts coverage/coverage-summary.json ≥ 80 % lines;
// the thresholds below make the same bar fail locally too.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    // After every suite: removes the keeper test admin, so `supabase test db` starts clean (L241).
    globalSetup: ["./tests/support/global-setup.ts"],
    // Integration tests share one real local Supabase (plan §5). Files run one at a time, so one
    // suite's rows (members, leads, alert jobs) never land in another suite's assertions.
    fileParallelism: false,
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "html"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}"],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
