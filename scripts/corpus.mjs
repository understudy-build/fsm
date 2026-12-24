import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { build } from "esbuild"
import ts from "ts6"

const source = process.env.FSM_CORPUS ?? "../implicit-state-machines-examples"
const index = "corpus/source.json"
const read = (path) => readFileSync(path, "utf8")
const recorded = JSON.parse(read(index))
const notes = Object.create(null)
const fresh = {}
for (const name of readdirSync(source, { recursive: true }).toSorted((a, b) =>
  a < b ? -1 : a > b ? 1 : 0,
)) {
  if (name === "README.md" || !name.endsWith(".md")) continue
  const raw = read(join(source, name))
  const rows = raw
    .split("## Replays")[1]
    ?.split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
  if (!rows?.length) throw Error("No replay table in " + name)
  const runs = Object.create(null),
    schedule = Object.create(null)
  for (const row of rows) {
    const fields = row.split("|").map((s) => s.trim())
    if (fields.length !== 5 || !fields[1] || !fields[2] || !fields[3])
      throw Error("Invalid row in " + name)
    const [, run, input, observation] = fields
    runs[run] = (runs[run] ?? 0) + 1
    ;(schedule[run] ??= []).push({ input, observation })
  }
  const path = name.slice(0, -3)
  fresh[path] = { sha256: createHash("sha256").update(raw).digest("hex"), runs }
  notes[path] = { title: raw.split("\n")[0].replace(/^# /, ""), schedule }
}
if (!isDeepStrictEqual(JSON.parse(JSON.stringify(fresh)), recorded)) {
  const changed = Array.from(new Set([...Object.keys(recorded), ...Object.keys(fresh)])).filter(
    (key) => recorded[key]?.sha256 !== fresh[key]?.sha256,
  )
  throw Error(
    "Source changed. Review these examples and update their index entries: " + changed.join(", "),
  )
}

// Show the exact TypeScript behind the selected replay, including local helper declarations.
for (const name of readdirSync("corpus").filter((f) => f.endsWith(".ts"))) {
  const file = "corpus/" + name
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true)
  let start
  for (const statement of source.statements) {
    if (statement.getText(source).endsWith("= suite()")) {
      start = statement.end
      continue
    }
    if (start === undefined || !ts.isExpressionStatement(statement)) continue
    const call = statement.expression
    if (
      !ts.isCallExpression(call) ||
      !ts.isPropertyAccessExpression(call.expression) ||
      call.expression.name.text !== "runs"
    )
      continue
    const registration = call.expression.expression
    if (!ts.isCallExpression(registration)) continue
    const [key, model] = registration.arguments
    const note = notes[key.text]
    const external = { pipeline: "examples/release.ts", desk: "examples/quote.ts" }[
      model.getText(source)
    ]
    if (external) {
      note.code = read(external)
      note.file = external
    } else {
      const declarations = source.text.slice(start, statement.getStart(source)).trim()
      const definition = registration.getText(source)
      note.code = [declarations, definition].filter(Boolean).join("\n\n")
      note.file = file
    }
    start = statement.end
  }
}
for (const [path, note] of Object.entries(notes))
  if (!note.code) throw Error("Missing model for " + path)

const result = await build({
  stdin: {
    contents: `import {mount} from "./demo/corpus.ts"; mount(document.querySelector("main"),${JSON.stringify(notes)})`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  minify: true,
  write: false,
  target: "es2022",
  charset: "utf8",
})
const html = read("demo/corpus.html").replace(
  "<!-- bundle -->",
  () =>
    "<script>" + result.outputFiles[0].text.replaceAll(/<\/script/gi, "<\\/script") + "</script>",
)
mkdirSync("artifacts", { recursive: true })
writeFileSync("artifacts/corpus.html", html)
const counts = Object.values(recorded).flatMap((entry) => Object.values(entry.runs))
console.log(
  "artifacts/corpus.html •",
  Object.keys(recorded).length,
  "source hashes verified,",
  counts.length,
  "runs,",
  counts.reduce((a, b) => a + b, 0),
  "observations",
)
