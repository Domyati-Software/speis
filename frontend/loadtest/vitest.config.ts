import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Keep timing loops out of the ordinary test run.
export default defineConfig({
  plugins: [react()],
  test: {
    include: ["loadtest/*.bench.tsx"],
    disableConsoleIntercept: true,
    testTimeout: 180_000,
  },
});
