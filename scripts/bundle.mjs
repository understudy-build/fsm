import { basename, resolve } from "node:path"
import { gzipSync } from "node:zlib"

import { build } from "esbuild"

const peers = ["react", "vue", "solid-js", "svelte", "@solidjs/web"]
export const target = "es2022"
// Original ranking, reviewed rows, string projector and the first Standard Schema API.
export const baselines = ["14b14d6", "c746100", "e298929", "ceb6286"]

export async function bundle(
  contents,
  { root = process.cwd(), loader = "js", mode = "production" } = {},
) {
  const result = await build({
    stdin: { contents, resolveDir: root, loader },
    bundle: true,
    format: "esm",
    minify: true,
    target,
    platform: "browser",
    legalComments: "none",
    define: { "process.env.NODE_ENV": JSON.stringify(mode) },
    jsx: "automatic",
    external: peers,
    write: false,
    metafile: true,
    // The examples normally import the TS sources. Measure what a consumer gets after tsc.
    plugins: [
      {
        name: "compiled-examples",
        setup(builder) {
          builder.onResolve({ filter: /^\.\.\/src\// }, ({ path }) => ({
            path: resolve(root, "dist", basename(path)),
          }))
        },
      },
    ],
  })
  const file = result.outputFiles[0]
  const bytes = file.contents
  const gzip = gzipSync(bytes, { level: 9 }).length
  const inputs = Object.entries(Object.values(result.metafile.outputs)[0].inputs)
    .filter(([, stats]) => stats.bytesInOutput)
    .map(([path]) => path)
  const modules = inputs.map((path) =>
    path.includes("dist/visual/") ? "visual/" + basename(path) : basename(path),
  )
  const validators = ["valibot", "zod"].filter((name) =>
    inputs.some((path) => path.includes(`node_modules/${name}/`)),
  )
  return { code: file.text, modules, validators, minified: bytes.length, gzip }
}
