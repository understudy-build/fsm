import { fileURLToPath } from "node:url"

import { fsm } from "@understudy-build/fsm/vite"
import { defineConfig } from "vite"

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [fsm()],
  build: { outDir: "../artifacts/relay", emptyOutDir: true },
})
