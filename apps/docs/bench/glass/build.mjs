import { build } from "vite";
import stylex from "@stylexjs/unplugin/vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
if (!process.argv[2]) throw Error("Supply a fresh output directory");
await build({
  root: resolve(import.meta.dirname, process.argv[3] ?? "."),
  configFile: false,
  base: "./",
  mode: "production",
  resolve: { dedupe: ["react", "react-dom"] },
  plugins: [
    stylex({
      dev: false,
      runtimeInjection: false,
      useCSSLayers: false,
      unstable_moduleResolution: { type: "commonJS" },
    }),
    react(),
  ],
  build: { outDir: resolve(process.argv[2]), emptyOutDir: false, manifest: true, target: "es2022" },
});
