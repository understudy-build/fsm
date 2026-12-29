import { svelte } from "@sveltejs/vite-plugin-svelte"
import { playwright } from "@vitest/browser-playwright"
import { defineConfig } from "vitest/config"

/** The framework tests in a real browser, with its own events, rendering and fetch. */
export default defineConfig({
  plugins: [svelte({ configFile: false })],
  // Finding these late would load a second React in the middle of a run.
  optimizeDeps: { include: ["react-dom/client", "react-dom/server", "vue/server-renderer"] },
  publicDir: "node_modules/msw/lib",
  resolve: {
    tsconfigPaths: true,
    alias: [{ find: /^\.\/intercept\.js$/, replacement: "./intercept.browser.js" }],
  },
  test: {
    // Left out: tests that fake media events, start Node servers or watch the server see an abort.
    include: [
      "tests/network/frameworks.test.tsx",
      "tests/{react,react-19,vue,solid,svelte,react-persist}.test.{ts,tsx}",
      "tests/{inspect-react,inspect-adapters,parallel-adapters}.test.tsx",
    ],
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
})
