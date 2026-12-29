import { checker, problems, styles } from "./build.mjs"

// Usage: node verify.mjs [style] [count]
const [style, count = "1000"] = process.argv.slice(2)
let failed = false
for (const problem of problems)
  for (const name of style ? [style] : styles) {
    const { run } = await checker(problem, name)
    const broken = await run({ count: Number(count) })
    failed ||= broken !== undefined
    console.log(`${problem} ${name}: ${broken ?? "follows the rules"}`)
  }
process.exitCode = failed ? 1 : 0
