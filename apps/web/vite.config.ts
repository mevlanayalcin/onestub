import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [react() as never],
  worker: { format: "es" },
  resolve: {
    alias: {
      "@onestub/sdk": fileURLToPath(
        new URL("../../packages/sdk/src/index.ts", import.meta.url),
      ),
    },
  },
  define: {
    global: "globalThis",
  },
});
