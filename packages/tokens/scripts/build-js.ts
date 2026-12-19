import { mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const src = path.join(root, "src");
const output = path.join(root, "dist");
const entries = Array.from(new Bun.Glob("**/*.ts").scanSync({ cwd: src }))
  .filter((file) => !/\.(?:test|test-styles)\.ts$|(?:^|\/)generate-[^/]+\.ts$/.test(file))
  .sort()
  .map((file) => path.join(src, file));

if (!entries.length) throw new Error("No token source modules found.");

const stage = await mkdtemp(path.join(root, ".tokens-build-"));
try {
  // StyleX consumes the ESM modules and their relative .stylex imports in the consuming app.
  const build = Bun.spawn(
    [
      process.execPath,
      "build",
      "--no-bundle",
      "--target=browser",
      "--format=esm",
      "--entry-naming=[dir]/[name].js",
      "--root",
      src,
      "--outdir",
      stage,
      ...entries,
    ],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  );
  if ((await build.exited) !== 0) throw new Error("Could not transpile token source modules.");
  await rm(output, { recursive: true, force: true });
  await rename(stage, output);
} finally {
  await rm(stage, { recursive: true, force: true });
}
