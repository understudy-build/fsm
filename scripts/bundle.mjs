import { basename, resolve } from "node:path"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"

const peers = ["react", "vue", "solid-js", "svelte", "@solidjs/web"]
export const target = "es2022"

export async function bundle(contents) {
  const result = await build({
    stdin: { contents, resolveDir: process.cwd() },
    bundle: true,
    format: "esm",
    minify: true,
    target,
    platform: "browser",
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
            path: resolve("dist", basename(path)),
          }))
        },
      },
    ],
  })
  const file = result.outputFiles[0]
  const bytes = file.contents
  const gzip = gzipSync(bytes, { level: 9 }).length
  const modules = Object.entries(Object.values(result.metafile.outputs)[0].inputs)
    .filter(([, stats]) => stats.bytesInOutput)
    .map(([path]) => basename(path))
  return { code: file.text, modules, minified: bytes.length, gzip }
}
