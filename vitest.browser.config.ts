import { svelte } from "@sveltejs/vite-plugin-svelte"
import { playwright } from "@vitest/browser-playwright"
import { defineConfig } from "vitest/config"

import { fsm } from "./src/vite.js"

// Left out: tests that fake media events, start Node servers or watch the server see an abort.
const include = [
  "tests/browser/native.tsx",
  "tests/network/frameworks.test.tsx",
  "tests/{react,react-19,vue,solid,svelte,react-persist}.test.{ts,tsx}",
  "tests/{inspect-react,inspect-adapters,parallel-adapters}.test.tsx",
]

/** The framework tests in a real browser, with its own events, rendering and fetch. */
export default defineConfig({
  plugins: [fsm(), svelte({ configFile: false })],
  // Finding these late would load a second React in the middle of a run.
  optimizeDeps: {
    include: [
      "react-dom/client",
      "react-dom/server",
      "vue/server-renderer",
      "@tanstack/query-core",
    ],
  },
  define: {
    __VUE_OPTIONS_API__: true,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
  },
  publicDir: "node_modules/msw/lib",
  resolve: {
    tsconfigPaths: true,
    alias: [{ find: /^\.\/intercept\.js$/, replacement: "./intercept.browser.js" }],
  },
  test: {
    include,
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright(),
      // Only Chromium lets a test collect garbage.
      instances: [
        { browser: "chromium", include: [...include, "tests/browser/leaks.tsx"] },
        { browser: "firefox" },
        { browser: "webkit" },
      ],
    },
  },
})
