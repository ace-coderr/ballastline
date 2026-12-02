import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Served from https://ace-coderr.github.io/ballastline/ in production.
// The app uses hash routing (added with the pages), so deep links work on static hosting.
export default defineConfig(({ command }) => ({
  base: command === "build" ? "/ballastline/" : "/",
  plugins: [react()],
}));
