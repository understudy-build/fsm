import { resolve } from "node:path"

import { svelte } from "@sveltejs/vite-plugin-svelte"
import { defineConfig, type Plugin } from "vitest/config"

/** `--mode dist` runs a test on the built files, whose private property names are shortened. */
const built: Plugin = {
  name: "built",
  enforce: "pre",
  resolveId: (path) =>
    path.startsWith("../src/") ? resolve("dist", path.slice("../src/".length)) : undefined,
}

export default defineConfig(({ mode }) => ({
  plugins: [svelte({ configFile: false }), ...(mode === "dist" ? [built] : [])],
  test: { server: { deps: { inline: [/solid-js/, /@solidjs/] } } },
  resolve: { tsconfigPaths: mode !== "dist", conditions: ["browser", "development"] },
}))
