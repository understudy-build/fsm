import { resolve } from "node:path"

import { svelte } from "@sveltejs/vite-plugin-svelte"
import react from "@vitejs/plugin-react"
import { configDefaults, defineConfig, type Plugin } from "vitest/config"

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

// Runtime fixtures deliberately mount partial views to exercise a single binding.
// The Vite integration tests build complete screens with coverage enabled.
const native: Plugin = {
  name: "test-native-views",
  enforce: "pre",
  async transform(code, id) {
    // Relay sets the pragma in a TypeScript project of its own.
    const native =
      id.includes("/desk/") || code.includes("@jsxImportSource @understudy-build/fsm/dom")
    if (id.endsWith(".tsx") && native) {
      const { compile } = await import("./src/compiler/lower.js")
      return compile(code, { file: id })
    }
  },
}

export default defineConfig(({ mode }) => ({
  plugins: [
    native,
    svelte({ configFile: false }),
    ...(mode === "dist" ? [built] : []),
    ...(mode === "compiler" ? [compiler] : []),
  ],
  test: {
    // Relay runs its HTTP and browser suites with node --test against the built package.
    exclude: [...configDefaults.exclude, "desk/**/*.test.ts"],
    server: { deps: { inline: [/solid-js/, /@solidjs/] } },
    ...(mode === "compiler" && {
      include: ["tests/*react*.test.tsx", "tests/{parallel-adapters,network/frameworks}.test.tsx"],
    }),
  },
  resolve: { tsconfigPaths: mode !== "dist", conditions: ["browser", "development"] },
}))
