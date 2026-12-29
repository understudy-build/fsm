// Usage: node mistakes.mjs <problem> <style> [--library checkout] [--compiler-only]
// Makes one mistake at a time and records what notices it: the compiler, the rules, or nothing.
// With --compiler-only, it does not try the mistakes that compile against the rules.
import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"

import ts from "ts5"

import { bundleCheck, checkout, root } from "./build.mjs"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    library: { type: "string", default: checkout },
    "compiler-only": { type: "boolean", default: false },
  },
})
const [problem, style] = positionals
const library = resolve(values.library)
const file = resolve(root, problem, `${style}.ts`)
const source = readFileSync(file, "utf8")

const tree = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true)
const texts = new Set()
const edits = []
// Declarations that only carry types are not part of the behavior.
const typesProperty = { xstate: "types", xstate6: "schemas" }
const typeOnly = (node) =>
  ts.isTypeNode(node) ||
  ts.isImportDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  (ts.isPropertyAssignment(node) && node.name.getText() === typesProperty[style])
function walk(node, visit) {
  if (typeOnly(node)) return
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}
walk(tree, (node) => ts.isStringLiteral(node) && texts.add(node.text))
const names = [...texts]
walk(tree, (node) => {
  const start = node.getStart()
  const property =
    ts.isPropertyAssignment(node) ||
    ts.isShorthandPropertyAssignment(node) ||
    ts.isSpreadAssignment(node) ||
    ts.isMethodDeclaration(node)
  const statement =
    ts.isExpressionStatement(node) ||
    ts.isIfStatement(node) ||
    ts.isReturnStatement(node) ||
    ts.isForOfStatement(node)
  if (property) {
    const comma = /^\s*,/.exec(source.slice(node.end))?.[0].length ?? 0
    edits.push({ start, end: node.end + comma, by: "" })
  } else if (statement)
    edits.push({ start, end: node.end, by: ts.isBlock(node.parent) ? "" : "{}" })
  else if (ts.isStringLiteral(node) && names.length > 1) {
    const other = names[(names.indexOf(node.text) + 1) % names.length]
    edits.push({ start, end: node.end, by: JSON.stringify(other) })
  }
})

let text = source
let version = 0
const config = ts.getParsedCommandLineOfConfigFile(
  resolve(root, "tsconfig.json"),
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic() {},
  },
)
const dist = resolve(library, "dist")
const options = {
  ...config.options,
  noUnusedLocals: false,
  noUnusedParameters: false,
  paths: {
    "@understudy-build/fsm": [`${dist}/index.d.ts`],
    "@understudy-build/fsm/*": [`${dist}/*.d.ts`],
  },
}
const service = ts.createLanguageService({
  ...ts.sys,
  useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  getScriptFileNames: () => [file],
  getScriptVersion: (name) => (name === file ? String(version) : "0"),
  getScriptSnapshot(name) {
    const content = name === file ? text : ts.sys.readFile(name)
    return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
  },
  getCompilationSettings: () => options,
  getDefaultLibFileName: ts.getDefaultLibFilePath,
  getCurrentDirectory: () => root,
})
const compiles = () =>
  !service.getSyntacticDiagnostics(file).length && !service.getSemanticDiagnostics(file).length
async function breaks() {
  let code
  try {
    code = await bundleCheck(problem, style, { library, replace: { file, text } })
  } catch {
    return true
  }
  // A correct solution needs well under a second.
  const trial = spawn(process.execPath, ["--max-old-space-size=256", resolve(root, "trial.mjs")], {
    stdio: ["pipe", "ignore", "ignore"],
    timeout: 8_000,
    killSignal: "SIGKILL",
  })
  trial.stdin.on("error", () => {})
  trial.stdin.end(code)
  const [status] = await once(trial, "exit")
  return status !== 0
}

const print = (value) => process.stdout.write(JSON.stringify(value), () => process.exit(0))
const fault = compiles() ? ((await breaks()) ? "breaks the rules" : undefined) : "does not compile"
if (fault) {
  print({ fault })
  await new Promise(() => {})
}
const compilerOnly = values["compiler-only"]
const result = {
  total: edits.length,
  compiler: 0,
  ...(!compilerOnly && { rules: 0, unnoticed: [] }),
}
for (const { start, end, by } of edits) {
  text = source.slice(0, start) + by + source.slice(end)
  version++
  if (!compiles()) result.compiler++
  else if (compilerOnly) continue
  else if (await breaks()) result.rules++
  else {
    const line = source.slice(0, start).split("\n").length
    const removed = source.slice(start, end).replace(/\s+/g, " ").slice(0, 80)
    result.unnoticed.push(`${line}: ${removed}${by && by !== "{}" ? ` -> ${by}` : ""}`)
  }
}
const scanner = ts.createScanner(ts.ScriptTarget.ES2022, true, ts.LanguageVariant.Standard, source)
let tokens = 0
while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) tokens++
print({ ...result, tokens })
