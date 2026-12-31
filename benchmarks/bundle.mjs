import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, resolve } from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"

import { build } from "esbuild"

const groupedResources = new Map()
const peers = ["react", "vue", "solid-js", "svelte", "@solidjs/web"]
export const target = "es2022"

// Older releases published core helpers in groups. Give the same benchmark consumers
// access to those implementations without changing the reference checkout.
export function baseline(root) {
  const { exports } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"))
  if (!exports["./compose"] || exports["./machine"]) return root
  const dir = mkdtempSync(resolve(tmpdir(), "fsm-baseline-"))
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }))
  for (const part of ["package.json", "dist"])
    cpSync(resolve(root, part), resolve(dir, part), { recursive: true })
  const groups = ["activities", "compose", "workflow", "persist", "verify", "inspect"]
  const imports = groups.map((name) => `export * from "./${name}.js"`)
  if (exports["./resources"]) {
    // These fixtures use call, run and watch exclusively on resources. Route them
    // to the old resource operators, not the ordinary functions of the same name.
    const entry = resolve(dir, "dist/borrowed-entry.js")
    writeFileSync(
      entry,
      'export * from "./index.js"\nexport { call, run, watch } from "./resources.js"\n',
    )
    groupedResources.set(dir, entry)
    imports.push(
      'export { resource, slot, call as resourceCall, run as resourceRun, watch as resourceWatch } from "./resources.js"',
    )
  }
  for (const ext of ["js", "d.ts"])
    appendFileSync(resolve(dir, "dist/index." + ext), "\n" + imports.join("\n") + "\n")
  return dir
}

/** Bundle a consumer of the package that is built in `root`, here or in another checkout. */
export async function bundle(
  contents,
  { loader = "js", mode = "production", root = ".", borrowed = false } = {},
) {
  const result = await build({
    stdin: { contents, resolveDir: process.cwd(), loader },
    // Ignore the path aliases of the repository, which lead to the sources.
    tsconfigRaw: {},
    bundle: true,
    // An older release can lack a namespace member. Counting a call to undefined
    // would make an incompatible consumer appear smaller in the comparison.
    logOverride: { "import-is-undefined": "error" },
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
          if (borrowed && groupedResources.has(root))
            builder.onResolve({ filter: /^@understudy-build\/fsm$/ }, () => ({
              path: groupedResources.get(root),
            }))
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
