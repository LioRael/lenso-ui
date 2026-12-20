import preserveWatchOutput from "../../scripts/preserve-watch-output.js";
import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    // Keep the synchronous GPU lens renderer out of ordinary glass imports.
    "glass-scene": "src/glass-scene.ts",
    "motion/index": "src/motion/index.ts",
    "fusion/index": "src/fusion-entry.ts",
    "scene-raster-worker": "src/scene-raster-worker.ts",
    "fusion-worker": "src/fusion-worker.ts",
    "fusion-contour-worker": "src/fusion-contour-worker.ts",
    "react/index": "src/react/index.ts",
    "react/fusion-worker": "src/fusion-worker.ts",
    "react/fusion-contour-worker": "src/fusion-contour-worker.ts",
  },
  deps: { neverBundle: ["@lenso/tokens", "react"] },
  dts: false,
  format: "esm",
  outExtensions: () => ({ js: ".js" }),
  outDir: "dist",
  platform: "browser",
  plugins: [preserveWatchOutput()],
});
