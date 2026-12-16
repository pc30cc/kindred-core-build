import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";
import os from "os";
import path from "path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    // Server-side units (billing math, policy gates) are covered too — these
    // are pure modules, so the jsdom environment costs nothing here.
    include: ["src/**/*.{test,spec}.{ts,tsx}", "server/**/*.{test,spec}.ts"],
    // Vitest runs one worker per CPU minus one. On a 2-CPU GitHub runner
    // (what the CI jobs got on 2026-12-16; 4 CPUs before) that is a single
    // worker: the full suite went from about 8 to 22-27 minutes and hit the
    // jobs' 30-minute limit. In CI, keep at least two. `--no-file-parallelism`
    // still forces one.
    maxWorkers: process.env.CI ? Math.max(2, os.availableParallelism() - 1) : undefined,
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
