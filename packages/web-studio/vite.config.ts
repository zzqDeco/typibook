import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

function workspacePath(relativePath: string): string {
  return decodeURIComponent(new URL(relativePath, import.meta.url).pathname);
}

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: "@typibook/design-tokens/css",
        replacement: workspacePath("../design-tokens/src/tokens.css"),
      },
      {
        find: "@typibook/design-tokens",
        replacement: workspacePath("../design-tokens/src/index.ts"),
      },
      {
        find: "@typibook/ui-kit/styles",
        replacement: workspacePath("../ui-kit/src/styles.css"),
      },
      {
        find: "@typibook/ui-kit",
        replacement: workspacePath("../ui-kit/src/index.ts"),
      },
      {
        find: "@typibook/client-sdk",
        replacement: workspacePath("../client-sdk/src/index.ts"),
      },
      {
        find: "@typibook/contracts",
        replacement: workspacePath("../contracts/src/index.ts"),
      },
    ],
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4320",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
