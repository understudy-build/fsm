import { suite } from "./suite.js"

export const { cases, examples } = suite()

const drawer = {
  catalog: ["A"],
  busy: false,
  error: "",
  clearError: Infinity,
  closed: false,
  added: false,
  announcement: "",
  reset: Infinity,
  log: [] as string[],
}
function failAdd(s: typeof drawer, reason: string) {
  s.error = reason
  s.clearError = 3000
  s.busy = false
}
cases("shopping/add", {
  initial: drawer,
  steps: {
    add(
      s,
      {
        id,
        quantity = 1,
        plan = null,
        trackingFails = false,
      }: { id: string; quantity?: number; plan?: string | null; trackingFails?: boolean },
    ) {
      if (!id || !quantity) return
      if (!s.catalog.includes(id)) {
        s.log.push("mismatch")
        failAdd(s, "generic")
        return
      }
      s.busy = true
      if (trackingFails) s.log.push("tracking")
      return [
        { _tag: "track", id },
        { _tag: "write", id, quantity, plan },
      ]
    },
    finish(s, result: "accepted" | "reject" | { error: string } | { closeFails: true }) {
      if (!s.busy) return
      s.busy = false
      if (result === "reject") {
        s.log.push("transport")
        failAdd(s, "generic")
        return
      }
      if (typeof result === "object" && "error" in result) {
        failAdd(s, result.error)
        return
      }
      s.added = true
      if (result === "accepted") s.closed = true
      else {
        s.log.push("close")
        s.announcement = "Product"
        s.reset = 2000
      }
    },
    advance(s, at: number) {
      if (at >= s.clearError) s.error = ""
      if (at >= s.reset) {
        s.added = false
        s.announcement = ""
      }
    },
  },
}).runs(({ add, finish, advance }) => {
  const write = [
    { _tag: "track" as const, id: "A" },
    { _tag: "write" as const, id: "A", quantity: 1, plan: null },
  ]
  return {
    Mismatch: [[add({ id: "B" }), { error: "generic", busy: false, $outputs: [] }]],
    Tracking: [
      [
        add({ id: "A", trackingFails: true }),
        finish("accepted"),
        { log: ["tracking"], closed: true, $outputs: write },
      ],
    ],
    Refusal: [
      [
        add({ id: "A" }),
        finish({ error: "unavailable" }),
        { error: "unavailable", closed: false, busy: false },
      ],
    ],
    Transport: [
      [
        add({ id: "A" }),
        finish("reject"),
        { error: "generic", busy: false, clearError: 3000 },
        advance(3000),
        { error: "" },
      ],
    ],
    Close: [
      [
        add({ id: "A" }),
        finish({ closeFails: true }),
        { added: true, closed: false, announcement: "Product", reset: 2000, $outputs: write },
        advance(2000),
        { announcement: "", added: false, $outputs: [] },
      ],
    ],
  }
})

type Item = { variant: string; qty: number; price: number }
type Baseline = Item[] | "malformed" | null
const line = (qty: number, price = 10): Item => ({ variant: "A", qty, price })
const index = (items: Item[]) => new Map(items.map((item) => [item.variant, item.qty]))
cases("shopping/cart-delta", {
  initial: {
    baseline: [line(1)] as Baseline,
    reads: [] as Baseline[],
    visible: [] as Item[],
    total: 10,
  },
  steps: {
    corrupt(s) {
      s.baseline = "malformed"
    },
    read(s) {
      s.reads.push(s.baseline)
    },
    fetched(s, items: Item[]) {
      const old = s.reads.shift()
      s.visible = items
      s.total = items.reduce((sum, item) => sum + item.price * item.qty, 0)
      if (old === "malformed" || old === undefined) return
      const previous = index(old ?? []),
        current = index(items)
      const changes = []
      for (const variant of new Set([...previous.keys(), ...current.keys()])) {
        const qty = (current.get(variant) ?? 0) - (previous.get(variant) ?? 0)
        if (qty) changes.push({ variant, qty })
      }
      if (changes.length) {
        s.baseline = items
        return { _tag: "delta", changes }
      }
      return
    },
  },
}).runs(({ read, fetched, corrupt }) => {
  const delta = (qty: number) => ({ _tag: "delta" as const, changes: [{ variant: "A", qty }] })
  return {
    Quantity: [
      [read(), fetched([line(3)]), read(), fetched([line(2)]), { $outputs: [delta(2), delta(-1)] }],
    ],
    Price: [[read(), fetched([line(1, 20)]), { total: 20, baseline: [line(1)], $outputs: [] }]],
    Split: [[read(), fetched([line(2), line(1)]), { visible: [line(2), line(1)], $outputs: [] }]],
    Overlap: [
      [read(), read(), fetched([line(2)]), fetched([line(2)]), { $outputs: [delta(1), delta(1)] }],
    ],
    Corrupt: [
      [
        corrupt(),
        read(),
        fetched([line(4)]),
        read(),
        fetched([line(4)]),
        { visible: [line(4)], baseline: "malformed", $outputs: [] },
      ],
    ],
  }
})

cases("shopping/code", {
  initial: {
    offer: "A",
    code: "",
    stored: {} as Record<string, { code: string; expires: number }>,
    busy: false,
    error: false,
    copied: false,
    announcement: "",
    fadeAt: Infinity,
    fading: false,
    clipboardError: false,
  },
  steps: {
    load(s, { offer, hour, remount }: { offer: string; hour: number; remount?: boolean }) {
      if (remount) {
        s.code = ""
        s.copied = s.fading = false
        s.fadeAt = Infinity
        s.announcement = ""
      }
      s.offer = offer
      for (const [id, entry] of Object.entries(s.stored))
        if (entry.expires <= hour) delete s.stored[id]
      s.code = s.stored[offer]?.code ?? s.code
    },
    reveal(s) {
      s.busy = true
      s.error = false
      return { _tag: "fetch", offer: s.offer }
    },
    finish(s, { code, hour }: { code: string | null; hour: number }) {
      s.busy = false
      if (!code) {
        s.error = true
        return
      }
      s.code = code
      s.stored[s.offer] = { code, expires: hour + 48 }
    },
    copy(s, at: number) {
      if (!s.copied) {
        s.copied = true
        s.announcement = "Copied"
        s.fadeAt = at + 2000
      }
      return { _tag: "clipboard", code: s.code }
    },
    reject(s) {
      s.clipboardError = true
    },
    advance(s, now: number) {
      if (now >= s.fadeAt + 300) {
        s.copied = s.fading = false
        s.fadeAt = Infinity
        s.announcement = ""
      } else if (now >= s.fadeAt) s.fading = true
    },
  },
}).runs(({ load, reveal, finish, copy, reject, advance }) => {
  const get = [reveal(), finish({ code: "SALE", hour: 0 })] as const,
    write = { _tag: "clipboard" as const, code: "SALE" }
  return {
    Restore: [
      [
        ...get,
        load({ offer: "A", hour: 47, remount: true }),
        { code: "SALE", $outputs: [{ _tag: "fetch", offer: "A" }] },
      ],
      [load({ offer: "A", hour: 49, remount: true }), { code: "", stored: {}, busy: false }],
    ],
    Clipboard: [
      [
        ...get,
        { code: "SALE" },
        copy(0),
        reject(),
        { copied: true, announcement: "Copied", $outputs: [write] },
      ],
      [copy(1000), advance(2000), { fading: true, $outputs: [write] }],
      [advance(2300), { copied: false, fading: false, announcement: "", code: "SALE" }],
    ],
    Reuse: [[...get, load({ offer: "B", hour: 0 }), { offer: "B", code: "SALE" }]],
  }
})

const prompts = {
  enabled: true,
  queue: ["A"],
  history: [] as string[],
  seen: [] as string[],
  loading: [] as string[],
  active: "",
  products: [] as string[],
}
function publish(s: typeof prompts, id: string) {
  s.seen.push(id)
  s.active = id
  return { _tag: "open", id }
}
cases("shopping/display", {
  initial: prompts,
  steps: {
    launch(
      s,
      {
        id,
        hidden,
        requiresProducts,
      }: { id: string; hidden?: boolean; requiresProducts?: boolean },
    ) {
      s.history.push(id)
      s.queue = s.queue.filter((q) => q !== id)
      if (!s.enabled) return
      if (hidden) {
        s.seen.push(id)
        return
      }
      if (requiresProducts) {
        s.loading.push(id)
        return { _tag: "lookup", id }
      }
      return publish(s, id)
    },
    disable(s) {
      s.enabled = false
    },
    finish(s, { id, products }: { id: string; products: string[] | null }) {
      if (!s.loading.includes(id)) return
      s.loading = s.loading.filter((x) => x !== id)
      if (!products?.length) return
      s.products = products
      return publish(s, id)
    },
  },
}).runs(({ launch, disable, finish }) => {
  const lookup = launch({ id: "A", requiresProducts: true })
  return {
    Hidden: [
      [
        launch({ id: "A", hidden: true }),
        { seen: ["A"], history: ["A"], active: "", $outputs: [] },
      ],
    ],
    Empty: [
      [lookup, { history: ["A"], queue: [], active: "", $outputs: [{ _tag: "lookup", id: "A" }] }],
      [finish({ id: "A", products: [] }), { history: ["A"], active: "", $outputs: [] }],
    ],
    Late: [
      [lookup, disable(), { enabled: false, loading: ["A"] }],
      [
        finish({ id: "A", products: ["X", "Y"] }),
        { active: "A", products: ["X", "Y"], $outputs: [{ _tag: "open", id: "A" }] },
      ],
    ],
  }
})

type Limits = {
  id: string
  now: number
  gap?: number
  globalGap?: number | null
  cap?: number
  globalCap?: number
  missing?: boolean
}
cases("shopping/frequency", {
  initial: { history: [] as { id: string; at: number }[] },
  steps: {
    display(s, entry: { id: string; at: number }) {
      s.history.push(entry)
    },
    check(
      s,
      { id, now, gap = 0, globalGap = 30, cap = Infinity, globalCap = Infinity, missing }: Limits,
    ) {
      const local = s.history.filter((x) => x.id === id)
      const exceeds = (entries: typeof local, limit: number) =>
        !missing && entries.filter((x) => now - x.at < 86400).length >= limit
      const recent = (entries: typeof local, seconds: number) =>
        entries.some((x) => now - x.at < seconds)
      const blocked =
        exceeds(local, cap) ||
        recent(local, gap) ||
        exceeds(s.history, globalCap) ||
        recent(s.history, globalGap ?? 0)
      return { _tag: blocked ? "refused" : "allowed", id }
    },
  },
}).runs(({ display, check }) => {
  const yes = { _tag: "allowed" as const, id: "A" },
    no = { _tag: "refused" as const, id: "A" },
    cap = { id: "A", cap: 2, now: 0 }
  const pair = [display({ id: "A", at: -23 * 3600 }), display({ id: "A", at: -3600 })] as const
  return {
    Boundary: [
      [display({ id: "B", at: -29 }), check({ id: "A", now: 0 }), { $outputs: [no] }],
      [check({ id: "A", now: 1 }), { $outputs: [yes] }],
    ],
    Different: [
      [
        display({ id: "B", at: -2 }),
        display({ id: "A", at: -40 }),
        check({ id: "A", now: 0, globalGap: null, gap: 60 }),
        check({ id: "C", now: 0, globalGap: null }),
        { $outputs: [no, { _tag: "allowed", id: "C" }] },
      ],
    ],
    Cap: [
      [...pair, check(cap), { $outputs: [no] }],
      [check({ ...cap, now: 61 * 60 }), { $outputs: [yes] }],
    ],
    Missing: [[...pair, check({ ...cap, missing: true }), { $outputs: [yes] }]],
  }
})

const photoKey = (image: string) => image.split("?")[0]!
const gallery = { media: ["A", "B"], appended: [] as string[], variant: "", key: "", index: 0 }
cases("shopping/gallery", {
  initial: gallery,
  steps: {
    variant(s, { id, image, explicit }: { id: string; image: string; explicit?: boolean }) {
      const normalized = photoKey(image)
      const key = normalized === s.media[0] && !explicit ? "" : normalized
      if (s.variant === id && s.key === key) return
      s.variant = id
      s.key = key
      if (!key) return
      const photos = [...s.media, ...s.appended]
      const index = photos.findIndex((photo) => photoKey(photo) === key)
      if (index < 0) {
        s.appended.push(image)
        s.index = photos.length
      } else s.index = index
    },
    navigate(s, index: number) {
      s.index = index
    },
    update(s, media: string[]) {
      s.media = media
    },
    view(s) {
      return { _tag: "photo", image: [...s.media, ...s.appended][s.index] }
    },
  },
}).runs(({ variant, navigate, update, view }) => {
  const b = variant({ id: "b", image: "B?size=1" }),
    c = variant({ id: "c", image: "C" })
  return {
    Manual: [
      [b, navigate(0), { index: 0 }],
      [variant({ id: "b", image: "B?size=2" }), { index: 0, key: "B" }],
    ],
    Fallback: [
      [navigate(1), variant({ id: "a", image: "A" }), { index: 1 }],
      [variant({ id: "a", image: "A", explicit: true }), { index: 0 }],
    ],
    Append: [[c, b, c, { index: 2, appended: ["C"] }]],
    Reorder: [
      [
        c,
        update(["X", "A", "B"]),
        view(),
        {
          index: 2,
          media: ["X", "A", "B"],
          appended: ["C"],
          $outputs: [{ _tag: "photo", image: "B" }],
        },
      ],
    ],
  }
})

type Offer = { id: string; priority: number; created: number; delay?: number }
const queue = {
  processing: false,
  visible: "",
  queue: [] as Offer[],
  timers: new Map<string, { offer: Offer; due: number } | undefined>(),
  displayed: new Set<string>(),
}
function enqueue(s: typeof queue, offer: Offer) {
  if (!s.queue.some((x) => x.id === offer.id)) s.queue.push(offer)
}
cases("shopping/prompts", {
  initial: queue,
  steps: {
    produce(s, { at, offers }: { at: number; offers: Offer[] }) {
      if (s.processing) return
      for (const offer of offers) {
        if (s.displayed.has(offer.id)) continue
        if (!offer.delay) enqueue(s, offer)
        else if (!s.timers.has(offer.id)) s.timers.set(offer.id, { offer, due: at + offer.delay })
      }
    },
    advance(s, now: number) {
      for (const [id, timer] of s.timers) {
        if (!timer || timer.due > now) continue
        if (s.processing) timer.due += 500
        else {
          enqueue(s, timer.offer)
          s.timers.set(id, undefined)
        }
      }
    },
    consume(s, { eligible, spacing = true }: { eligible: string[]; spacing?: boolean }) {
      s.processing = true
      if (s.visible && !spacing) return
      const valid = s.queue
        .filter((o) => eligible.includes(o.id))
        .sort((a, b) => b.priority - a.priority || b.created - a.created)
      const first = valid[0]
      if (valid.length !== 1) s.processing = false
      if (!first) return
      s.visible = first.id
      s.displayed.add(first.id)
      s.queue = s.queue.filter((o) => o.id !== first.id)
      return { _tag: "launch", id: first.id }
    },
    eligibleAgain(s, id: string) {
      s.visible = ""
      s.displayed.delete(id)
    },
  },
}).runs(({ produce, advance, consume, eligibleAgain }) => {
  const a = { id: "A", priority: 1, created: 1 },
    b = { id: "B", priority: 1, created: 2 }
  const tick = produce({ at: 0, offers: [a] }),
    more = produce({ at: 1000, offers: [b] }),
    spaced = consume({ eligible: ["A", "B"] }),
    noGap = consume({ eligible: ["A", "B"], spacing: false })
  const delayed = { ...a, delay: 500 }
  return {
    Tie: [
      [produce({ at: 0, offers: [a, b] }), spaced, { visible: "B", queue: [a], processing: false }],
    ],
    Single: [
      [tick, spaced, { visible: "A", queue: [], processing: true }],
      [more, spaced, { queue: [], processing: false }],
    ],
    Visible: [
      [
        tick,
        noGap,
        more,
        noGap,
        more,
        noGap,
        { processing: true, queue: [], $outputs: [{ _tag: "launch", id: "A" }] },
      ],
    ],
    Delay: [
      [
        produce({ at: 0, offers: [delayed] }),
        advance(500),
        spaced,
        eligibleAgain("A"),
        spaced,
        produce({ at: 2000, offers: [delayed] }),
        advance(2500),
        { queue: [], timers: new Map([["A", undefined]]), $outputs: [{ _tag: "launch", id: "A" }] },
      ],
    ],
  }
})

const products = [..."ABCDEFGH"]
type Swap = { index: number; product: string; due: number }
const scan = {
  products,
  grid: products.slice(0, 6),
  reduced: false,
  focus: 0,
  tour: [] as number[],
  hopAt: 950,
  swap: null as Swap | null,
  hidden: [] as number[],
}
function stopScan(s: typeof scan) {
  s.swap = null
  s.hopAt = Infinity
}
cases("shopping/scan", {
  initial: scan,
  steps: {
    reduce(s) {
      s.reduced = true
      stopScan(s)
    },
    replace(s, items: string[]) {
      stopScan(s)
      s.products = items
      s.grid = items.slice(0, 6)
      s.tour = []
    },
    advance(s, now: number) {
      const outputs = []
      while (Math.min(s.hopAt, s.swap?.due ?? Infinity) <= now) {
        if (s.swap && s.swap.due <= s.hopAt) {
          s.grid[s.swap.index] = s.swap.product
          s.hidden = s.hidden.filter((i) => i !== s.swap!.index)
          s.swap = null
          continue
        }
        s.hopAt += 470
        if (!s.grid.length) {
          s.focus = 0
          s.tour = []
          break
        }
        if (!s.tour.length) {
          s.tour = s.grid.map((_, i) => i + 1)
          if (s.tour[0] === s.focus) s.tour.push(s.tour.shift()!)
        }
        s.focus = s.tour.shift()!
        outputs.push({ _tag: "focus", tile: s.focus })
        const product = s.products.find((p) => !s.grid.includes(p)),
          index = s.grid.findIndex((_, i) => i + 1 !== s.focus)
        if (!s.swap && product && index >= 0) {
          s.swap = { product, index, due: Infinity }
          outputs.push({ _tag: "preload", product })
        }
      }
      return outputs
    },
    preload(s, { product, at, failed }: { product: string; at: number; failed?: boolean }) {
      if (s.swap?.product !== product) return
      if (failed) {
        s.swap = null
        return
      }
      s.hidden.push(s.swap.index)
      s.swap.due = at + 220
    },
  },
}).runs(({ reduce, replace, advance, preload }) => {
  const fresh = [..."IJKLMN"]
  return {
    Slow: [
      [
        advance(950),
        advance(1420),
        {
          focus: 2,
          $outputs: [
            { _tag: "focus", tile: 1 },
            { _tag: "preload", product: "G" },
            { _tag: "focus", tile: 2 },
          ],
        },
      ],
      [
        preload({ product: "G", at: 1420 }),
        { hidden: [1] },
        advance(1640),
        { grid: [..."AGCDEF"], hidden: [], focus: 2 },
      ],
    ],
    Restart: [
      [
        advance(950),
        replace(fresh),
        preload({ product: "G", at: 1000 }),
        advance(1220),
        { grid: fresh, swap: null },
      ],
    ],
    Reduced: [
      [reduce(), advance(5000), { grid: [..."ABCDEF"], focus: 0, swap: null, $outputs: [] }],
    ],
    Fade: [
      [
        advance(950),
        preload({ product: "G", at: 960 }),
        reduce(),
        advance(5000),
        { grid: [..."ABCDEF"], hidden: [1], swap: null },
      ],
    ],
  }
})

type Section = "A" | "B"
const section = () => ({ value: "", accepted: false, busy: false, submitted: false, error: false })
cases("shopping/signup", {
  initial: {
    A: section(),
    B: section(),
    prompt: "form",
    message: "form",
    attachments: ["form"],
    seen: false,
  },
  steps: {
    fill(s, { id, value }: { id: Section; value: string }) {
      s[id].value = value
    },
    accept(s, id: Section) {
      s[id].accepted = true
    },
    submit(s, id: Section) {
      const form = s[id]
      if (!form.accepted || !form.value || form.submitted || form.busy) return
      form.busy = true
      form.error = false
      return { _tag: "submit", id, value: form.value, offer: "offer" }
    },
    finish(s, { id, result }: { id: Section; result: boolean | "rejected" }) {
      const form = s[id]
      if (!form.busy) return
      form.busy = false
      if (result !== true) {
        form.error = true
        return
      }
      form.submitted = true
      s.prompt = s.message = "thanks"
      s.attachments = []
      s.seen = true
      return { _tag: "ack", id }
    },
  },
}).runs(({ fill, accept, submit, finish }) => {
  const a = fill({ id: "A", value: "one" }),
    start = [a, accept("A"), submit("A")] as const,
    ok = finish({ id: "A", result: true }),
    failed = finish({ id: "A", result: false })
  const error = { ...section(), value: "one", accepted: true, error: true },
    request = { _tag: "submit" as const, id: "A" as const, value: "one", offer: "offer" }
  return {
    Gate: [
      [a, submit("A"), { A: { ...section(), value: "one" }, B: section(), $outputs: [] }],
      [
        accept("A"),
        submit("A"),
        ok,
        {
          prompt: "thanks",
          message: "thanks",
          attachments: [],
          seen: true,
          $outputs: [request, { _tag: "ack", id: "A" }],
        },
      ],
    ],
    Retry: [
      [...start, failed, { A: error }],
      [
        submit("A"),
        { A: { ...error, busy: true, error: false } },
        finish({ id: "A", result: "rejected" }),
        { A: error },
      ],
    ],
    Parallel: [
      [
        ...start,
        fill({ id: "B", value: "two" }),
        accept("B"),
        submit("B"),
        ok,
        finish({ id: "B", result: true }),
        {
          $outputs: [
            request,
            { ...request, id: "B", value: "two" },
            { _tag: "ack", id: "A" },
            { _tag: "ack", id: "B" },
          ],
        },
      ],
    ],
  }
})

type Area = "persistent" | "session"
type Storage = Record<string, string>
const managed = (key: string) => ["stamp", "email", "preference"].includes(key)
cases("shopping/storage", {
  initial: { persistent: {} as Storage, session: {} as Storage, email: "old", server: false },
  steps: {
    setup(s, { area, values, server = false }: { area: Area; values: Storage; server?: boolean }) {
      s[area] = values
      s.server = server
    },
    sync(s, { area, values }: { area: Area; values: Storage }) {
      const local = s[area],
        shop = Number(local.stamp),
        checkout = Number(values.stamp)
      if (Number.isFinite(checkout) && (!Number.isFinite(shop) || checkout > shop)) {
        for (const key of Object.keys(local)) if (managed(key)) delete local[key]
        for (const [key, value] of Object.entries(values)) {
          if (!managed(key)) continue
          if (area === "persistent" && key === "email") {
            if (s.server) continue
            s.email = value
          }
          local[key] = value
        }
        return
      }
      const entries = Object.entries(local).filter(([key, value]) => managed(key) && value)
      if (entries.length) return { _tag: "export", area, values: Object.fromEntries(entries) }
      return
    },
  },
}).runs(({ setup, sync }) => {
  const local = { stamp: "9", preference: "shop" },
    other = { stamp: "5", preference: "checkout" },
    session = { ...other, stamp: "7" }
  const shop = setup({ area: "persistent", values: local }),
    out = { _tag: "export" as const, area: "persistent" as const, values: local }
  return {
    Split: [
      [
        shop,
        setup({ area: "session", values: { stamp: "4" } }),
        sync({ area: "persistent", values: other }),
        sync({ area: "session", values: session }),
        { session, $outputs: [out] },
      ],
    ],
    Tie: [
      [
        shop,
        sync({ area: "persistent", values: { ...other, stamp: "9" } }),
        { persistent: local, $outputs: [out] },
      ],
    ],
    Empty: [
      [
        setup({ area: "persistent", values: { stamp: "9", preference: "" } }),
        sync({ area: "persistent", values: other }),
        { $outputs: [{ ...out, values: { stamp: "9" } }] },
        sync({ area: "persistent", values: { stamp: "10", preference: "" } }),
        { persistent: { stamp: "10", preference: "" } },
      ],
    ],
    Profile: [
      [
        setup({ area: "persistent", values: { email: "old", stamp: "1" } }),
        sync({ area: "persistent", values: other }),
        { email: "old", persistent: other },
      ],
    ],
    Server: [
      [
        setup({ area: "persistent", values: { stamp: "1" }, server: true }),
        sync({ area: "persistent", values: { ...other, email: "new" } }),
        { persistent: other, email: "old" },
      ],
    ],
  }
})
