import { defineConfig, minimal2023Preset } from "@vite-pwa/assets-generator/config";

const background = { resizeOptions: { background: "#166534" } };

// The notification badge is not made here: when the jar changes, redraw
// `scripts/notification-badge.svg` and render it to `public/notification-badge.png`.
export default defineConfig({
  preset: {
    ...minimal2023Preset,
    maskable: { ...minimal2023Preset.maskable, ...background },
    apple: { ...minimal2023Preset.apple, ...background },
  },
  images: ["public/logo.svg"],
});
