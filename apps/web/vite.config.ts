import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Served from https://ace-coderr.github.io/ballastline/ in production.
// The app uses hash routing, so deep links work on static hosting.
export default defineConfig(({ command }) => ({
  base: command === "build" ? "/ballastline/" : "/",
  plugins: [react()],
  define: { global: "globalThis" },
  resolve: { alias: { buffer: "buffer/" } },
  server: {
    // The engine imports the Anchor IDLs from the repository root.
    fs: { allow: ["../.."] },
  },
  build: { chunkSizeWarningLimit: 1500 },
}));
