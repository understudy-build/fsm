import { svelte } from "@sveltejs/vite-plugin-svelte"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [svelte({ configFile: false })],
  test: { server: { deps: { inline: [/solid-js/, /@solidjs/] } } },
  resolve: { conditions: ["browser", "development"] },
})
