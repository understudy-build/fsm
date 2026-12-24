import { mkdirSync, readFileSync, writeFileSync } from "node:fs"

import { build } from "esbuild"

const result = await build({
  stdin: {
    contents: 'import {mount} from "./demo/app.ts"; mount(document.querySelector("main"))',
    resolveDir: process.cwd(),
  },
  bundle: true,
  minify: true,
  write: false,
  target: "es2022",
})
const html = readFileSync("demo/index.html", "utf8")
mkdirSync("artifacts", { recursive: true })
writeFileSync(
  "artifacts/autosave.html",
  html.replace("<!-- bundle -->", () => "<script>" + result.outputFiles[0].text + "</script>"),
)
