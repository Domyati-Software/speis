import { defineConfig, devices } from "@playwright/test";

const API_PORT = Number(process.env.E2E_API_PORT ?? 8100);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5174);

/** Runs against a real backend on a disposable database. Start it with `mise run e2e`.
 * `E2E_API_PORT` and `E2E_WEB_PORT` move the servers aside for a second checkout. */
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${WEB_PORT}`,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    locale: "de-DE",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: `uv run litestar run --port ${API_PORT}`,
      cwd: "../backend",
      url: `http://localhost:${API_PORT}/api/health`,
      reuseExistingServer: false,
      env: { PUBLIC_URL: `http://localhost:${WEB_PORT}`, OFF_URL: "http://127.0.0.1:9" },
    },
    {
      command: `pnpm vite --port ${WEB_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      env: { SPEIS_API: `http://localhost:${API_PORT}` },
    },
  ],
});
