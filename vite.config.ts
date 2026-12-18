/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const pkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf-8"),
) as { version: string };

// GitHub Pages project site: served under /diary-app-web/.
export default defineConfig({
  base: "/diary-app-web/",
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    VitePWA({
      // Auto-update: the SW activates as soon as the new one is ready.
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg"],
      manifest: {
        name: "Diary",
        short_name: "Diary",
        description:
          "Time capsules and daily notes, synced through your own Google Drive",
        lang: "ko",
        start_url: "/diary-app-web/",
        scope: "/diary-app-web/",
        display: "standalone",
        orientation: "portrait",
        theme_color: "#4a6fa5",
        background_color: "#101014",
        icons: [
          { src: "icons/pwa-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/pwa-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "icons/pwa-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // Pre-cache the app shell; runtime caching for GIS/Drive is left to
        // the browser (tokens must never be served from a cache).
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        navigateFallback: "/diary-app-web/index.html",
        navigateFallbackDenylist: [/^\/diary-app-web\/.*\.png$/, /^\/diary-app-web\/.*\.svg$/],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      },
      devOptions: { enabled: false },
    }),
  ],
  test: {
    environment: "node",
  },
});
