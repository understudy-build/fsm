import { basename, resolve } from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"

import { build } from "esbuild"

const peers = ["react", "vue", "solid-js", "svelte", "@solidjs/web"]
export const target = "es2022"

/** Bundle a consumer of the package that is built in `root`, here or in another checkout. */
export async function bundle(contents, { loader = "js", mode = "production", root = "." } = {}) {
  const result = await build({
    stdin: { contents, resolveDir: process.cwd(), loader },
    // Ignore the path aliases of the repository, which lead to the sources.
    tsconfigRaw: {},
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
    plugins: [
      {
        name: "built-package",
        setup(builder) {
          // A package resolves its own name through its `exports`.
          builder.onResolve({ filter: /^@understudy-build\/fsm(\/|$)/ }, (args) => {
            if (args.pluginData === builder) return
            const { path, kind } = args
            return builder.resolve(path, { kind, resolveDir: resolve(root), pluginData: builder })
          })
          // The explicit contract fixtures use relative source imports.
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
  const brotli = brotliCompressSync(bytes).length
  const inputs = Object.entries(Object.values(result.metafile.outputs)[0].inputs)
    .filter(([, stats]) => stats.bytesInOutput)
    .map(([path]) => path)
  const modules = inputs.map((path) =>
    path.includes("/visual/") ? "visual/" + basename(path) : basename(path),
  )
  const validators = ["valibot", "zod"].filter((name) =>
    inputs.some((path) => path.includes(`node_modules/${name}/`)),
  )
  return { code: file.text, modules, validators, minified: bytes.length, gzip, brotli }
}
