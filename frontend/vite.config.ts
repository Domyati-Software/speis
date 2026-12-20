import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { configDefaults } from "vitest/config";
import { manifest } from "./src/pwa/manifest.ts";
import { localizedPath, publicPaths } from "./src/welcome/publicPaths.ts";

const origin = new URL(process.env.SITE_URL || "https://speis.jsorial.com").origin;
const publicPages = publicPaths.flatMap((path) =>
  (["de", "en"] as const).map((lang) => ({ path: localizedPath(path, lang) })),
);

export default defineConfig(({ command }) => ({
  define: {
    ...(command === "serve" && { __BUILD_ID__: JSON.stringify("dev") }),
    __SITE_URL__: JSON.stringify(origin),
  },
  plugins: [
    tanstackStart({
      pages: [
        ...publicPages,
        { path: "/robots.txt", sitemap: { exclude: true } },
        { path: "/version.json", sitemap: { exclude: true } },
      ],
      prerender: {
        enabled: true,
        autoStaticPathsDiscovery: false,
        crawlLinks: false,
        autoSubfolderIndex: false,
        failOnError: true,
      },
      spa: { enabled: command === "build", maskPath: "/login", prerender: { outputPath: "/app" } },
      sitemap: { host: origin },
    }),
    react(),
    tailwindcss(),
    VitePWA({
      outDir: "dist/client",
      injectRegister: false,
      strategies: "injectManifest",
      srcDir: "src/pwa",
      filename: "sw.ts",
      registerType: "autoUpdate",
      includeAssets: ["favicon.ico", "apple-touch-icon-180x180.png"],
      manifest,
      injectManifest: {
        minify: true,
        globPatterns: ["**/*.{js,css,html,ico,png,webp,svg,woff2,wasm}"],
      },
    }),
  ],
  test: { exclude: [...configDefaults.exclude, "e2e/**"] },
  server: {
    ...(process.env.SPEIS_TUNNEL_HOST
      ? {
          allowedHosts: [process.env.SPEIS_TUNNEL_HOST],
          hmr: { clientPort: 443 },
        }
      : {}),
    proxy: {
      "/api": process.env.SPEIS_API ?? "http://localhost:8000",
      "/.well-known": process.env.SPEIS_API ?? "http://localhost:8000",
    },
  },
  // The prerender step fetches pages from this server at the address Vite reports. With "localhost"
  // Node may listen on ::1 while Vite reports 127.0.0.1, so `docker build` failed to connect.
  preview: { host: "127.0.0.1" },
}));
