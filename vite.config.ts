import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist/web", emptyOutDir: true },
  // During development, send API calls to the Express server.
  server: { proxy: { "/trials": "http://localhost:3000" } },
  test: { root: "." },
});
