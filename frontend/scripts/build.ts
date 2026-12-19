import { createBuilder } from "vite";
import type { VitePluginPWAAPI } from "vite-plugin-pwa";

// Both Vite environments must see the same version, including the /version.json route.
const builder = await createBuilder({
  define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
});
await builder.buildApp();

// Start writes HTML after Vite finishes bundling. Precache the completed client output.
const pwa = builder.config.plugins.find((plugin) => plugin.name === "vite-plugin-pwa")?.api as
  | VitePluginPWAAPI
  | undefined;
if (!pwa) throw new Error("Missing PWA plugin");
await pwa.generateSW();
