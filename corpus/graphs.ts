import { pipeline } from "../examples/release.js"
import { suite } from "./suite.js"

export const { cases, example, examples } = suite()

type Step = "prepare" | "review" | "publish"
cases("original/graphs/automation", {
  initial: {
    tasks: ["prepare"],
    handled: [] as Step[],
    comments: "",
    complete: false,
    defaultFirst: false,
  },
  steps: {
    reorder(s) {
      s.defaultFirst = true
    },
    result(s, { step, comments }: { step: Step; comments?: string }) {
      if (s.handled.includes(step)) return
      s.handled.push(step)
      if (comments) s.comments = comments
      if (step === "publish") {
        s.complete = true
        return
      }
      const target =
        step === "prepare" ? "review" : comments && !s.defaultFirst ? "prepare" : "publish"
      s.tasks.push(target)
      return { _tag: "task", target, comments: s.comments }
    },
  },
}).runs(({ reorder, result }) => {
  const ready = result({ step: "prepare" }),
    revise = result({ step: "review", comments: "again" })
  return {
    Straight: [
      [
        ready,
        result({ step: "review" }),
        result({ step: "publish" }),
        { tasks: ["prepare", "review", "publish"], complete: true },
      ],
    ],
    Duplicate: [[ready, ready, { tasks: ["prepare", "review"] }]],
    Revision: [
      [
        ready,
        { tasks: ["prepare", "review"] },
        revise,
        { $outputs: [{ _tag: "task", target: "prepare", comments: "again" }] },
      ],
      [ready, { complete: false, tasks: ["prepare", "review", "prepare"], $outputs: [] }],
    ],
    Ordering: [[reorder(), ready, revise, { tasks: ["prepare", "review", "publish"] }]],
  }
})

const tree = { root: ["A", "B"], B: ["C", "D"], D: ["E"] }
const backup = {
  listings: ["root"],
  copying: [] as string[],
  found: 0,
  ok: 0,
  failed: 0,
  cancelled: false,
}
function report(s: typeof backup) {
  if (!s.listings.length && !s.copying.length && !s.cancelled)
    return { _tag: "report", ok: s.ok, failed: s.failed }
  return
}
cases("original/graphs/folders", {
  initial: backup,
  steps: {
    list(s, id: keyof typeof tree) {
      for (const name of tree[id])
        if (Object.hasOwn(tree, name)) s.listings.push(name)
        else {
          s.copying.push(name)
          s.found++
        }
      s.listings = s.listings.filter((name) => name !== id)
      return report(s)
    },
    settle(s, { id, ok = true }: { id: string; ok?: boolean }) {
      s.copying = s.copying.filter((name) => name !== id)
      if (ok) s.ok++
      else s.failed++
      return report(s)
    },
    cancel(s) {
      s.cancelled = true
      return s.copying.map((id) => ({ _tag: "abort", id }))
    },
  },
}).runs(({ list, settle, cancel }) => {
  const root = list("root"),
    b = list("B"),
    d = list("D"),
    a = settle({ id: "A" }),
    c = settle({ id: "C" }),
    e = settle({ id: "E" })
  return {
    Growth: [
      [root, a, { found: 1, ok: 1, listings: ["B"], $outputs: [] }],
      [b, d, { found: 3, ok: 1, copying: ["C", "E"] }],
      [c, e, { $outputs: [{ _tag: "report", ok: 3, failed: 0 }] }],
    ],
    Partial: [
      [
        root,
        b,
        d,
        settle({ id: "C", ok: false }),
        a,
        e,
        { $outputs: [{ _tag: "report", ok: 2, failed: 1 }] },
      ],
    ],
    Late: [
      [
        root,
        cancel(),
        b,
        {
          cancelled: true,
          $outputs: [{ _tag: "abort", id: "A" }],
          copying: ["A", "C"],
          listings: ["D"],
        },
      ],
      [d, settle({ id: "A", ok: false }), c, e, { found: 3, ok: 2, $outputs: [] }],
    ],
  }
})

type Price = "retail" | "contract"
const sheet = {
  mode: "retail" as Price,
  retail: 12,
  contract: 8 as number | "total",
  tracked: "retail" as Price,
  total: 12 as number | "cycle",
  cached: undefined as number | undefined,
}
function calculate(s: typeof sheet) {
  const value = s[s.mode]
  s.total = value === "total" ? (s.cached ?? "cycle") : value
}
cases("original/graphs/formulas", {
  initial: sheet,
  steps: {
    edit(s, { cell, value }: { cell: Price; value: number }) {
      s[cell] = value
      if (s.tracked === cell) calculate(s)
    },
    select(s, mode: Price) {
      s.mode = mode
      calculate(s)
    },
    reference(s) {
      s.contract = "total"
    },
    rebuild(s) {
      s.tracked = s.mode
      s.cached = undefined
      calculate(s)
      if (s.contract === "total" && s.total !== "cycle") s.cached = s.total
    },
  },
}).runs(({ edit, select, reference, rebuild }) => {
  const retail = edit({ cell: "retail", value: 14 }),
    contract = edit({ cell: "contract", value: 9 }),
    switchPrice = select("contract")
  return {
    Tracked: [[retail, { total: 14 }]],
    Switch: [
      [switchPrice, { total: 8 }, contract, { total: 8 }],
      [retail, { total: 9 }],
    ],
    Rebuild: [[switchPrice, rebuild(), contract, { total: 9 }]],
    Cycle: [
      [reference(), rebuild(), { total: 12 }, switchPrice, { total: 12 }],
      [rebuild(), { total: "cycle" }],
    ],
  }
})

type Branch = "shipping" | "billing"
cases("original/graphs/nested-run", {
  initial: {
    address: null as Branch | null,
    jobs: [] as Branch[],
    results: {} as Partial<Record<Branch, boolean>>,
    unmatched: [] as number[],
  },
  steps: {
    call(s, branch: Branch) {
      s.address = branch
      s.jobs.push(branch)
    },
    result(s, { id, ok }: { id: number; ok: boolean }) {
      if (!s.jobs[id] || !s.address) {
        s.unmatched.push(id)
        return
      }
      s.results[s.address] = ok
      s.address = null
      if (Object.keys(s.results).length === 2) return { _tag: "combined", ...s.results }
      return
    },
  },
}).runs(({ call, result }) => {
  const shipping = call("shipping"),
    billing = call("billing"),
    accept = result({ id: 0, ok: true }),
    reject = result({ id: 1, ok: false })
  return {
    Serial: [
      [
        shipping,
        accept,
        billing,
        reject,
        { $outputs: [{ _tag: "combined", shipping: true, billing: false }] },
      ],
    ],
    Overlap: [
      [shipping, billing, accept, { results: { billing: true } }],
      [reject, { unmatched: [1], $outputs: [] }],
    ],
    Reverse: [
      [shipping, billing, reject, { address: null, results: { billing: false } }],
      [accept, { unmatched: [0], $outputs: [] }],
    ],
  }
})

type Line = [string, number]
cases("original/graphs/parts", {
  initial: { bolts: 0, warnings: [] as string[] },
  steps: {
    quote(s, { lines, back = false }: { lines: Line[]; back?: boolean }) {
      const catalog: Record<string, Line[]> = {
        desk: [
          ["leg", 2],
          ["brace", 1],
        ],
        leg: [["joint", 1]],
        brace: [["joint", 2]],
        joint: [["bolt", 3]],
      }
      if (back) catalog.joint!.push(["leg", 1])
      const visited = new Set<string>()
      function expand([id, n]: Line) {
        if (id === "bolt") {
          s.bolts += n
          return
        }
        if (visited.has(id)) {
          s.warnings.push(id)
          return
        }
        visited.add(id)
        for (const [part, count] of catalog[id]!) expand([part, n * count])
      }
      lines.forEach(expand)
    },
  },
}).runs(({ quote }) => ({
  Single: [[quote({ lines: [["leg", 2]] }), { bolts: 6, warnings: [] }]],
  Shared: [[quote({ lines: [["desk", 1]] }), { bolts: 6, warnings: ["joint"] }]],
  Split: [
    [
      quote({
        lines: [
          ["leg", 1],
          ["leg", 1],
        ],
      }),
      { bolts: 3, warnings: ["leg"] },
    ],
  ],
  Cycle: [[quote({ lines: [["leg", 1]], back: true }), { bolts: 3, warnings: ["leg"] }]],
}))

example("original/graphs/pipeline", pipeline).runs(() => {
  const tests = ["A", "B"]
  const compile = { type: "compile" } as const
  const both = { type: "discover" as const, data: { tests } }
  const failure = { type: "fail" as const, data: { test: "B" } }
  const report = [{ _tag: "failure" as const, test: "B" }]
  return {
    "Discovery first": [
      [both, compile, { started: tests }],
      [{ type: "pass", data: { test: "A" } }, failure, { started: tests, $outputs: report }],
    ],
    "Compile first": [
      [compile, both, { started: ["package", "A", "B"] }],
      [failure, { started: ["package", "A", "B"], $outputs: report }],
    ],
    Reversed: [
      [compile, { type: "discover", data: { tests, expandFirst: true } }, { started: tests }],
    ],
    Empty: [[{ type: "discover", data: { tests: [] } }, compile, { started: ["package"] }]],
    Excluded: [
      [
        both,
        { type: "exclude", data: { test: "B" } },
        compile,
        { type: "pass", data: { test: "A" } },
        { started: ["A", "package"] },
      ],
    ],
  }
})
