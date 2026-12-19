import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  cacheDir: "node_modules/.vite-icon-studio",
  plugins: [tailwindcss(), react()],
  server: { open: "/scripts/icon-studio/" },
  // Tile sees every draft, even before foods.yaml references it.
  resolve: {
    alias: { "./foodIcons.gen": fileURLToPath(new URL("./drawings.ts", import.meta.url)) },
  },
});
