import { suite } from "./suite.js"

export const { cases, examples } = suite()

type Invoice = { id: string; stage: "pay" | "confirm" | "refresh" }
type Confirmation = { id: string; result: "failure" | "ok" | { url: string } }
cases("transactions/invoices", {
  initial: {
    current: null as string | null,
    requests: [] as Invoice[],
    unpaid: ["A", "B"],
  },
  steps: {
    retry(s, id: string) {
      if (s.current === id || !s.unpaid.includes(id)) return
      s.current = id
      s.requests.push({ id, stage: "pay" })
      return { _tag: "pay", id }
    },
    confirm(s, id: string) {
      s.current = id
      s.requests.push({ id, stage: "confirm" })
      return { _tag: "confirm", id }
    },
    paid(s, { id, result }: { id: string; result: "required" | "ok" | "failure" }) {
      const pending = s.requests.find((r) => r.id === id && r.stage === "pay")
      if (!pending) return
      if (result === "failure") {
        s.requests.splice(s.requests.indexOf(pending), 1)
        s.current = null
        return { _tag: "notice" }
      }
      if (result === "required") s.current = id
      pending.stage = result === "required" ? "confirm" : "refresh"
      return { _tag: pending.stage, id }
    },
    confirmed(s, { id, result }: Confirmation) {
      const pending = s.requests.find((r) => r.id === id && r.stage === "confirm")
      if (!pending) return
      if (result === "ok") {
        pending.stage = "refresh"
        return { _tag: "refresh", id }
      }
      s.current = null
      s.requests.splice(s.requests.indexOf(pending), 1)
      if (result === "failure") return { _tag: "notice" }
      return { _tag: "redirect", url: result.url }
    },
    refreshed(s, { id, unpaid }: { id: string; unpaid: string[] }) {
      const index = s.requests.findIndex((r) => r.id === id && r.stage === "refresh")
      if (index < 0) return
      s.requests.splice(index, 1)
      s.unpaid = unpaid
      s.current = null
    },
  },
}).runs(({ retry, confirm, paid, confirmed, refreshed }) => {
  const pay = (id: string) => ({ _tag: "pay" as const, id })
  const b = { id: "B", stage: "pay" } as const
  const url = "https://pay.example/confirm"
  return {
    Overlap: [
      [retry("A"), retry("B"), { current: "B", $outputs: [pay("A"), pay("B")] }],
      [
        paid({ id: "A", result: "ok" }),
        refreshed({ id: "A", unpaid: ["B"] }),
        { current: null, requests: [b], unpaid: ["B"] },
      ],
      [retry("B"), { requests: [b, b], $outputs: [pay("B")] }],
    ],
    Challenge: [
      [
        retry("A"),
        paid({ id: "A", result: "required" }),
        { current: "A", $outputs: [pay("A"), { _tag: "confirm", id: "A" }] },
      ],
      [
        confirmed({ id: "A", result: { url } }),
        { current: null, $outputs: [{ _tag: "redirect", url }] },
      ],
    ],
    Failure: [
      [
        confirm("A"),
        confirmed({ id: "A", result: "failure" }),
        { current: null, $outputs: [{ _tag: "confirm", id: "A" }, { _tag: "notice" }] },
      ],
    ],
  }
})

type Fields = { title: string; owner: string }
type Wizard = {
  source: string
  sourceFields: Fields
  target: string | null
  fields: Fields | null
  screen: "search" | "fields" | "confirm" | "closed"
}
const wizard: Wizard = {
  source: "A",
  sourceFields: { title: "A", owner: "A" },
  target: null,
  fields: null,
  screen: "search",
}
function merge(s: Wizard) {
  if (!s.target || !s.fields) return
  return { _tag: "merge", source: s.source, target: s.target, fields: s.fields }
}
cases("transactions/merge", {
  initial: wizard,
  steps: {
    select(s, { id, fields }: { id: string; fields: Fields }) {
      s.target = id
      s.fields = fields
      s.screen = "fields"
    },
    takeSource(s, key: keyof Fields) {
      if (s.fields) s.fields[key] = s.sourceFields[key]
    },
    click(s, small: boolean) {
      if (small) {
        s.screen = "confirm"
        return
      }
      return merge(s)
    },
    confirm(s) {
      if (s.screen !== "confirm") return
      s.screen = "fields"
      return merge(s)
    },
    settle(s, ok: boolean) {
      s.screen = "closed"
      s.fields = null
      s.target = null
      return { _tag: ok ? "invalidate" : "error" }
    },
  },
}).runs(({ select, takeSource, click, confirm, settle }) => {
  const fields = { title: "B", owner: "B" }
  const choose = select({ id: "B", fields })
  const request = { _tag: "merge", source: "A", target: "B", fields }
  const combined = { ...request, fields: { title: "A", owner: "B" } }
  return {
    Desktop: [
      [choose, takeSource("title"), click(false), click(false), { $outputs: [combined, combined] }],
    ],
    Mobile: [
      [choose, click(true), confirm(), click(true), confirm(), { $outputs: [request, request] }],
    ],
    Failure: [
      [
        choose,
        click(false),
        settle(false),
        { screen: "closed", fields: null, $outputs: [request, { _tag: "error" }] },
      ],
    ],
    Success: [
      [
        choose,
        click(false),
        settle(true),
        { screen: "closed", $outputs: [request, { _tag: "invalidate" }] },
      ],
    ],
  }
})

type Status = "paid" | "partial" | "refunded"
cases("transactions/refund", {
  initial: {
    total: 100,
    cache: { A: "paid" } as Record<string, Status>,
    dialog: "A" as string | null,
    pending: false,
    refreshing: false,
  },
  steps: {
    submit(s, amounts: number[]) {
      const id = s.dialog
      if (!id) return
      const sum = amounts.reduce((a, b) => a + b, 0)
      if (s.cache[id]) s.cache[id] = sum >= s.total ? "refunded" : "partial"
      s.pending = true
      s.dialog = null
      return { _tag: "refund", id, amounts }
    },
    settle(s, _ok: boolean) {
      s.pending = false
      s.refreshing = true
      return { _tag: "invalidate" }
    },
    refresh(s, cache: Record<string, Status> | null) {
      s.refreshing = false
      if (cache) s.cache = cache
    },
  },
}).runs(({ submit, settle, refresh }) => ({
  Full: [
    [
      submit([60, 40]),
      {
        pending: true,
        cache: { A: "refunded" },
        dialog: null,
        $outputs: [{ _tag: "refund", id: "A", amounts: [60, 40] }],
      },
    ],
    [
      settle(false),
      { refreshing: true, cache: { A: "refunded" }, $outputs: [{ _tag: "invalidate" }] },
    ],
    [refresh({ A: "paid" }), { cache: { A: "paid" } }],
  ],
  Partial: [
    [submit([20]), settle(false), refresh(null), { cache: { A: "partial" }, refreshing: false }],
  ],
  Accepted: [
    [
      submit([20]),
      { cache: { A: "partial" } },
      settle(true),
      refresh({ A: "partial" }),
      { cache: { A: "partial" } },
    ],
  ],
}))

type Activation = "declined" | "failure" | "ok" | { url: string }
type PlanError = "conflict" | "invoice" | "other"
cases("transactions/restart", {
  initial: {
    cancelled: true,
    paymentReady: true,
    saving: false,
    activations: 0,
    error: null as PlanError | null,
    now: 0,
    scheduled: [] as { url: string; due: number }[],
    page: "account",
    plans: "monthly",
    remembered: null as string | null,
  },
  steps: {
    submit(s) {
      if (s.saving) return
      s.saving = true
      s.error = null
      return { _tag: "save", plans: s.plans }
    },
    saved(s, result: "ok" | PlanError) {
      s.saving = false
      if (result !== "ok") {
        s.error = result
        return { _tag: "error", reason: result }
      }
      if (s.cancelled && s.paymentReady) {
        s.activations++
        return { _tag: "activate" }
      }
      s.remembered = s.plans
      s.page = "plans"
      return [{ _tag: "updated" }, { _tag: "navigate", page: s.page }]
    },
    activated(s, result: Activation) {
      if (!s.activations) return
      s.activations--
      if (typeof result === "object") s.scheduled.push({ url: result.url, due: s.now + 4500 })
      if (result === "ok") s.cancelled = false
      s.remembered = s.plans
      s.page = "plans"
      const notice = typeof result === "object" ? "confirm" : result === "ok" ? "started" : result
      return [{ _tag: notice }, { _tag: "updated" }, { _tag: "navigate", page: s.page }]
    },
    navigate(s, page: string) {
      s.page = page
    },
    advance(s, ms: number) {
      s.now += ms
      const due = s.scheduled.filter((job) => job.due <= s.now)
      s.scheduled = s.scheduled.filter((job) => job.due > s.now)
      return due.map(({ url }) => ({ _tag: "push", url, from: s.page }))
    },
  },
}).runs(({ submit, saved, activated, navigate, advance }) => {
  const save = { _tag: "save" as const, plans: "monthly" }
  const start = [submit(), saved("ok")] as const
  const actions = [save, { _tag: "activate" as const }]
  const finish = [{ _tag: "updated" as const }, { _tag: "navigate" as const, page: "plans" }]
  const url = "https://pay.example/confirm"
  return {
    Gap: [
      [...start, { saving: false, activations: 1, $outputs: actions }],
      [...start, { activations: 2, $outputs: actions }],
    ],
    Decline: [
      [
        ...start,
        activated("declined"),
        { $outputs: [...actions, { _tag: "declined" }, ...finish] },
      ],
    ],
    Reject: [
      [...start, activated("failure"), { $outputs: [...actions, { _tag: "failure" }, ...finish] }],
    ],
    Challenge: [
      [
        ...start,
        activated({ url }),
        advance(2000),
        navigate("other"),
        { scheduled: [{ url, due: 4500 }], $outputs: [...actions, { _tag: "confirm" }, ...finish] },
      ],
      [advance(2600), { $outputs: [{ _tag: "push", url, from: "other" }] }],
    ],
    Conflict: [
      [
        submit(),
        saved("conflict"),
        {
          error: "conflict",
          activations: 0,
          $outputs: [save, { _tag: "error", reason: "conflict" }],
        },
      ],
    ],
  }
})
