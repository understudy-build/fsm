import { readFileSync } from "node:fs"

import { expect, test } from "vitest"

import { corpus } from "../corpus/index.js"

const index: Record<string, { runs: Record<string, number> }> = JSON.parse(
  readFileSync(new URL("../corpus/source.json", import.meta.url), "utf8"),
)

test("the corpus contains every indexed case, replay and observation row exactly once", () => {
  expect(corpus.map((c) => c.path).sort()).toStrictEqual(Object.keys(index).sort())
  for (const { path, runs } of corpus) {
    const sizes = Object.fromEntries(runs.map((run) => [run.name, run.rows]))
    expect(sizes, path).toStrictEqual(index[path]?.runs)
  }
})

for (const { path, runs } of corpus) {
  for (const run of runs) {
    test(path + " / " + run.name, () => {
      const frames = run.play()
      for (const { row, event, checks } of frames) {
        for (const { field, actual, expected } of checks) {
          expect(actual, "row " + (row + 1) + " after " + event.type + " • " + field).toStrictEqual(
            expected,
          )
        }
      }
    })
  }
}
