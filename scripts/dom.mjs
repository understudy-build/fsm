import { mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { fsm } from "@understudy-build/fsm/vite"
import { build } from "vite"

const output = resolve("artifacts/dom")
const entry = process.argv[2] ?? "examples/dom-demo.tsx"
const [
  {
    output: [bundle],
  },
] = await build({
  configFile: false,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [fsm()],
  build: {
    lib: { entry, formats: ["iife"], name: "demo" },
    write: false,
  },
})
mkdirSync(output, { recursive: true })
const page = resolve(output, "index.html")
writeFileSync(
  page,
  `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Native TSX · FSM</title>
<style>
*{box-sizing:border-box}
body{max-width:900px;margin:8vh auto;padding:0 24px;color:#183636;background:#f6f5ee;font:16px/1.5 system-ui}
h1,h2{font-family:Georgia,serif;font-weight:400;margin:0 0 16px}
h1{font-size:clamp(44px,7vw,74px);letter-spacing:-.04em}
h2{font-size:32px}
h3{margin:24px 0 4px;font-size:14px}
.columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));gap:18px;margin-top:32px}
.columns>section{min-width:0;background:#fff;border:1px solid #d5dad3;border-radius:14px;padding:24px}
button,textarea{font:inherit;border:1px solid #98aca8;border-radius:7px;padding:8px 12px}
button{color:white;background:#1a5550;cursor:pointer;margin-top:12px;border:none}
button:disabled{opacity:.6}
textarea,output{display:block;width:100%;margin-bottom:8px}
textarea,section[aria-label=Preview] output{min-height:100px;white-space:pre-wrap;overflow-wrap:anywhere}
:focus-visible{outline:3px solid #cb742b}
p,small{color:#506461}
</style><body><script>${bundle.code.replaceAll("</script", "<\\/script")}</script></body></html>`,
)
console.log(pathToFileURL(page).href)
