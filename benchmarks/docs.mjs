import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"

const file = "docs/design.md"
const cells = (line) => line.split("|").slice(1, -1)
const number = (cell) => Number(cell.replace(/\D/g, ""))

/**
 * Compare a table of docs/design.md with the measurements it states. `--write` updates the table.
 * `rows` maps the label of each row to its measured columns. A column in `slack` may differ by that
 * share, for output that depends on the Node release.
 */
export function checkTable(heading, rows, slack = {}) {
  const lines = readFileSync(file, "utf8").split("\n")
  const top = lines.findIndex((line, index) => index > lines.indexOf(heading) && line[0] === "|")
  if (!lines.includes(heading) || top < 0) throw Error(`${file} has no table under "${heading}"`)
  const columns = cells(lines[top]).map((cell) => cell.trim())
  const left = new Map(Object.entries(rows))
  const stale = []
  for (let index = top + 2; lines[index]?.[0] === "|"; index++) {
    const row = cells(lines[index])
    const label = row[0].trim()
    const measured = left.get(label)
    if (!measured) throw Error(`No measurement for the row ${label} of ${file}`)
    left.delete(label)
    for (const [column, value] of Object.entries(measured)) {
      const at = columns.indexOf(column)
      const stated = number(row[at])
      if (Math.abs(stated - value) > (slack[column] ?? 0) * value)
        stale.push(`${label} ${column}: ${stated} in the docs, ${value} measured`)
      row[at] = row[at].replace(/\d[\d,]*/, value.toLocaleString("en-US"))
    }
    lines[index] = `|${row.join("|")}|`
  }
  if (left.size) throw Error(`${file} has no row for ${[...left.keys()].join(", ")}`)
  if (process.argv.includes("--write")) {
    writeFileSync(file, lines.join("\n"))
    execFileSync("pnpm", ["exec", "oxfmt", file], { stdio: "inherit" })
  } else if (stale.length) {
    throw Error(`${file} is out of date. Run this command again with --write\n${stale.join("\n")}`)
  }
}
