import { chmodSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { resolve } from "node:path"

import { build } from "esbuild"

// The inspector ships as one file. It carries the drawing code of figure, so an app installs
// nothing else, and shares the modules of the library with the app that it looks at.
const figure = "node_modules/@understudy-build/figure/"
const { name, version } = JSON.parse(readFileSync(figure + "package.json", "utf8"))
const license = readFileSync(figure + "LICENSE.md", "utf8").trim()
await build({
  entryPoints: ["dist/visual/index.js"],
  outfile: "dist/visual/index.js",
  allowOverwrite: true,
  bundle: true,
  format: "esm",
  target: "es2022",
  plugins: [
    {
      name: "library",
      setup(builder) {
        builder.onResolve({ filter: /^\.\.\// }, ({ path, resolveDir }) =>
          resolveDir === resolve("dist/visual") ? { path, external: true } : undefined,
        )
      },
    },
  ],
  banner: { js: `/*! Contains ${name} ${version}\n\n${license}\n*/` },
})
const kept = /^(source|index\.js|index\.d\.ts|graph\.d\.ts)$/
for (const file of readdirSync("dist/visual")) if (!kept.test(file)) rmSync("dist/visual/" + file)
chmodSync("dist/visual/source/cli.js", 0o755)
