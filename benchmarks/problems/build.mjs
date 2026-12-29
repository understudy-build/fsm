import { resolve } from "node:path"

import { build } from "esbuild"

export const problems = [
  "downloads",
  "meeting",
  "preview",
  "exam",
  "workspace",
  "session",
  "trip",
  "pipeline",
]
export const styles = ["plain", "xstate", "xstate6", "fsm"]
export const root = resolve(import.meta.dirname)
/** This checkout. Pass another one as `library` to run the same solutions on its build. */
export const checkout = resolve(root, "../..")

/** Bundle a module against the library built in `library`. `replace` swaps the text of one file. */
export async function bundle(contents, { minify = false, replace, library = checkout } = {}) {
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: root, loader: "ts" },
    bundle: true,
    minify,
    write: false,
    format: "esm",
    target: "es2022",
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    tsconfigRaw: "{}",
    plugins: [
      {
        name: "library",
        setup(build) {
          build.onResolve({ filter: /^@understudy-build\/fsm/ }, ({ path }) => ({
            path: resolve(library, "dist", `${path.split("/")[2] ?? "index"}.js`),
          }))
          if (replace)
            build.onLoad({ filter: /\.ts$/ }, ({ path }) =>
              path === replace.file ? { contents: replace.text, loader: "ts" } : undefined,
            )
        },
      },
    ],
  })
  return outputFiles[0].contents
}
/** Import bundled code. Another `name` gives the same code its own module. */
export const load = (code, name = "") =>
  import(
    `data:text/javascript;base64,${Buffer.from(code).toString("base64")}#${encodeURIComponent(name)}`
  )
export const bundleCheck = (problem, style, options) =>
  bundle(
    `import { check } from "./check.js"
     import * as solution from "./${problem}/${style}.js"
     import * as problem from "./${problem}/rules.js"
     export const run = (options) => check(solution as never, problem as never, options)`,
    options,
  )
export const checker = async (problem, style) => load(await bundleCheck(problem, style))
