import { dirname, relative } from "node:path"

import { fsm } from "@understudy-build/fsm/vite"
import { build } from "vite"

export async function compile(entry, format = "es") {
  const root = dirname(entry)
  const [{ output }] = await build({
    root,
    configFile: false,
    logLevel: "warn",
    plugins: [fsm()],
    define: { "process.env.NODE_ENV": '"production"' },
    build: {
      write: false,
      lib: { entry, name: "app", formats: [format], fileName: () => "app.js" },
    },
  })
  const files = new Map()
  for (const chunk of output) {
    if (chunk.type !== "chunk") continue
    const sources = chunk.moduleIds.map((id) => relative(root, id))
    files.set(`/${chunk.fileName}`, { code: chunk.code, sources })
  }
  return files
}

// Intercept real browser imports, including the chunks that Vite shared between routes.
export async function serve(page, { files, script }) {
  const loaded = []
  await page.route("https://desk.test/**", (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === "/") {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><main></main><script type=module>
          import * as app from "./app.js"
          ${script}
        </script>`,
      })
    }
    const file = files.get(path)
    if (!file) return route.abort()
    loaded.push(...file.sources)
    return route.fulfill({ contentType: "text/javascript", body: file.code })
  })
  await page.goto("https://desk.test/")
  return loaded
}
