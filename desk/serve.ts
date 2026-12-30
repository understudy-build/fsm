import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { resolve } from "node:path"

import { createApi } from "./server/api.ts"

const build = resolve(import.meta.dirname, "../artifacts/relay")
const types: Record<string, string> = { js: "text/javascript", css: "text/css" }
export function relay(directory: string) {
  const api = createApi({ directory })
  const server = createServer((req, res) => {
    async function serve() {
      const path = new URL(req.url ?? "/", "http://localhost").pathname
      if (path.startsWith("/api/")) return api.handle(req, res)
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end()
        return
      }
      const asset = /^\/assets\/[-\w.]+\.(js|css)$/.exec(path)
      if (path.startsWith("/assets/") && !asset) {
        res.writeHead(404).end()
        return
      }
      const file = asset ? path.slice(1) : "index.html"
      const data = await readFile(resolve(build, file))
      res
        .writeHead(200, {
          "content-type": (asset ? types[asset[1]!] : "text/html") + "; charset=utf-8",
          "cache-control": asset ? "public,max-age=31536000,immutable" : "no-store",
          "x-content-type-options": "nosniff",
        })
        .end(data)
    }
    void serve().catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  return {
    async listen(port = 0) {
      await new Promise<void>((ready, reject) =>
        server.once("error", reject).listen(port, "127.0.0.1", ready),
      )
      const bound = server.address()
      if (!bound || typeof bound === "string") throw new Error("Missing local port")
      return "http://127.0.0.1:" + bound.port
    },
    async close() {
      api.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

if (import.meta.main) {
  const app = relay(resolve(import.meta.dirname, "../artifacts/relay-data"))
  console.log("Relay is running at", await app.listen(Number(process.env.PORT ?? 4173)))
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void app.close())
}
