import { resolve } from "node:path"

import { svelte } from "@sveltejs/vite-plugin-svelte"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vitest/config"

/** `--mode dist` runs a test on the built files, whose private property names are shortened. */
const built: Plugin = {
  name: "built",
  enforce: "pre",
  resolveId(path) {
    for (const source of ["../src/", "../../src/", resolve("src") + "/"])
      if (path.startsWith(source)) return resolve("dist", path.slice(source.length))
  },
}

/** `--mode compiler` runs the React tests with their components compiled, as an application does. */
const compiler = react({ include: /\/(tests|examples)\/.*\.tsx$/, compiler: true })

export default defineConfig(({ mode }) => ({
  plugins: [
    svelte({ configFile: false }),
    ...(mode === "dist" ? [built] : []),
    ...(mode === "compiler" ? [compiler] : []),
  ],
  test: {
    server: { deps: { inline: [/solid-js/, /@solidjs/] } },
    ...(mode === "compiler" && {
      include: ["tests/*react*.test.tsx", "tests/{parallel-adapters,network/frameworks}.test.tsx"],
    }),
  },
  resolve: { tsconfigPaths: mode !== "dist", conditions: ["browser", "development"] },
}))
