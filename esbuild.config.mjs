import esbuild from "esbuild";
import { builtinModules as builtins } from "node:module";

const mode = process.argv[2];
const prod = mode === "production";

if (mode === "harness") {
  // Standalone browser bundle for the screenshot harness (no Obsidian APIs).
  await esbuild.build({
    entryPoints: ["harness/harness.ts"],
    bundle: true,
    format: "iife",
    target: "es2018",
    outfile: "harness/harness.js",
    logLevel: "info",
  });
} else {
  const ctx = await esbuild.context({
    entryPoints: ["src/main.ts"],
    bundle: true,
    external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtins],
    format: "cjs",
    target: "es2018",
    logLevel: "info",
    sourcemap: prod ? false : "inline",
    treeShaking: true,
    minify: prod,
    outfile: "main.js",
  });
  if (prod) {
    await ctx.rebuild();
    process.exit(0);
  } else {
    await ctx.watch();
  }
}
