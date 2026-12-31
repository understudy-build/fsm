import { readdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

import { transformSync } from "esbuild"
import { afterAll, expect, test } from "vitest"

import { outline } from "../src/facts.js"
import { runtime } from "../src/model.js"
import type { RuntimeModel } from "../src/transition.js"
import type { Edit, Graph } from "../src/visual/graph.js"
import { compiler } from "../src/visual/source/compiler.js"
import { read } from "../src/visual/source/read.js"
import { agree, change, Refusal, sourceOf } from "../src/visual/source/write.js"

const tool = await compiler(process.cwd())
afterAll(() => tool.close())

/** Run a file as it would be after an edit, on the modules that the test already has. */
async function evaluator(file: string, text: string) {
  const known = new Map<string, unknown>()
  for (const [, name] of text.matchAll(/from "([^"]+)"/g))
    known.set(name!, await import(name!.startsWith(".") ? resolve(dirname(file), name!) : name!))
  return (next: string) => {
    const { code } = transformSync(next, { loader: "tsx", format: "cjs", jsx: "automatic" })
    const module = { exports: {} as Record<string, RuntimeModel> }
    // eslint-disable-next-line typescript/no-implied-eval
    new Function("module", "exports", "require", code)(module, module.exports, (name: string) =>
      known.get(name),
    )
    return module.exports
  }
}

/** The same machine, whatever order it is told in. */
const plain = ({ initial, states, groups, edges, work }: Graph) => {
  const sorted = (list: readonly unknown[]) => list.map((item) => JSON.stringify(item)).sort()
  return {
    initial,
    states: sorted(states),
    groups: sorted(Object.entries(groups).map(([name, inside]) => [name, sorted(inside)])),
    edges: sorted(
      edges.map(({ from, event, to, kind, sender }) => [from, event, to, kind, sender ?? ""]),
    ),
    work: sorted(work.map(({ state, name, kind }) => [state, name, kind])),
  }
}

/** Every edit that a click could ask for, sensible or not. */
function editsOf(
  { states, groups, edges }: Graph,
  rows: ReturnType<typeof sourceOf>["rows"],
): Edit[] {
  return Object.entries(rows).flatMap(([row, { events }]): Edit[] => [
    { kind: "rename state", state: row, name: "renamed" },
    { kind: "remove state", state: row },
    { kind: "add state", state: "fresh", from: row, event: "goFresh" },
    ...states.map((to): Edit => ({ kind: "add event", from: row, event: "extra", to })),
    ...Object.keys(events).flatMap((event): Edit[] => {
      const inside = groups[row] ?? [row]
      const goals = edges.filter(
        (edge) => edge.event === event && edge.kind === "enter" && inside.includes(edge.from),
      )
      return [
        { kind: "remove event", from: row, event },
        ...[...new Set(goals.map(({ to }) => to))].flatMap((to) =>
          states
            .filter((next) => next !== to)
            .map((next): Edit => ({ kind: "retarget event", from: row, event, to, next })),
        ),
      ]
    }),
  ])
}

const examples = readdirSync("examples").filter((name) =>
  /^export const \w+ = .*\bmachine\b/m.test(readFileSync("examples/" + name, "utf8")),
)
test.each([...examples.map((name) => "examples/" + name), "tests/unread.ts"])(
  "every edit of %s is refused or gives the machine that the editor draws",
  { timeout: 60_000 },
  async (name) => {
    const file = resolve(name)
    const text = readFileSync(file, "utf8")
    const run = await evaluator(file, text)
    let made = 0
    for (const [key, model] of Object.entries(run(text))) {
      if (!model || typeof model !== "object" || !(runtime in model)) continue
      const graph = outline(model)
      const all = read(tool, tool.parse(file, text))
      const index = all.findIndex((found) => agree(found, graph))
      const found = all[index]!
      const parse = (next: string) => read(tool, tool.parse(file, next))[index]
      for (const edit of editsOf(graph, sourceOf(found, graph).rows)) {
        const what = `${key} ${JSON.stringify(edit)}`
        let after: ReturnType<typeof change>
        try {
          after = change({ found, graph, edit, parse })
        } catch (cause) {
          if (!(cause instanceof Refusal)) throw cause
          expect(cause.message, what).toMatch(/\.$/)
          continue
        }
        made++
        const { states, edges } = after.graph
        // A machine that still names a removed state does not start. The compiler says so first.
        const dangling = edges.some(({ to }) => !states.includes(to))
        let actual: RuntimeModel | undefined
        try {
          actual = run(after.text)[key]
        } catch (cause) {
          expect(String(cause), what).toMatch(/Unknown|internal/)
          expect(dangling || edit.kind === "remove event", what).toBe(true)
          continue
        }
        expect(plain(outline(actual!)), what).toEqual(plain(after.graph))
      }
    }
    expect(made).toBeGreaterThan(0)
  },
)
