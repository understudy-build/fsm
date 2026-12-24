import { afterEach, expect, test, vi } from "vitest"

import { batch, deadline, debounce, resource, watch } from "../src/activities.js"
import { own } from "../src/binding.js"
import { child, history, nest, parallel } from "../src/compose.js"
import * as f from "../src/index.js"
import { record, type Recording } from "../src/inspect.js"
import { reproduce, virtualClock } from "../src/verify.js"
import { when } from "../src/workflow.js"

// Each model runs live for a while, with replies that arrive in any order. Its recording then has to
// take the same steps in a simulation, after a trip through JSON as in a bug report.

type Job = { settle: (value: unknown) => void; fail: (error: unknown) => void }
type Desk = { jobs: Job[]; streams: ((value: unknown) => void)[] }
type Any = f.Machine<f.Snapshot, f.Event, unknown, unknown, {}, unknown, never>
type Case = { readonly model: unknown; readonly options: (desk: Desk) => object }
type View = f.Snapshot & { readonly send: object; readonly children?: object }

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function random(seed: number) {
  let state = seed + 1
  return () => {
    state = (state * 48271) % 2147483647
    return state / 2147483647
  }
}
const service = (desk: Desk) => () =>
  new Promise<never>((resolve, reject) => {
    desk.jobs.push({ settle: resolve as (value: unknown) => void, fail: reject })
  })
const stream =
  (desk: Desk) =>
  (_: unknown, { push }: { push: (value: number) => void }) =>
    void desk.streams.push((value) => push(Number(value)))

const lookup = f.machine("idle", {
  idle: { search: f.to("loading", () => ({ city: "Paris" })) },
  loading: f.on(f.data<{ city: string }>, {
    search: f.to("loading"),
    cancel: "idle",
    find: f.task({ input: "city", done: "ready", fail: "failed" }),
    slow: f.after(500, "failed"),
  }),
  ready: f.on(f.data<number>, { search: "loading" }),
  failed: { search: f.to("loading", () => ({ city: "Lyon" })), idle: debounce(200, "idle") },
})
type Edit = { text: string; saved?: string }
const editor = f.machine(
  { state: "editing", data: { text: "" } },
  {
    editing: f.on(f.data<Edit>, {
      edit: f.stay((data, text: string) => ({ ...data, text: String(text) })),
      submit: [
        f.to("saving", (data) => (data.text.length > 1 ? data : f.skip)),
        f.stay(() => f.refuse("too short")),
      ],
      crash: f.stay(() => {
        throw new RangeError("no")
      }),
    }),
    saving: f.on(f.data<Edit>, {
      edit: f.stay((data, text: string) => ({ ...data, text: String(text) })),
      save: f.task({
        input: "text",
        onUnsubscribe: "finish",
        done: f.to("editing", (data) => ({ ...data, saved: data.text })),
        fail: f.to("editing", ({ text }, error) => ({
          text,
          saved: String((error as Error).message),
        })),
      }),
    }),
  },
)
const player = f.machine("playing", {
  playing: { toggle: "paused", tick: debounce(300, "paused") },
  paused: { toggle: "playing" },
})
const controls = f.machine("shown", {
  shown: { move: f.to("shown"), toggle: f.to("shown"), hide: f.after(400, "hidden") },
  hidden: { move: "shown", load: f.task({ done: "shown", fail: "shown" }) },
})
const video = f.machine("closed", {
  closed: { open: "opened" },
  opened: parallel({ player, controls })({ close: "closed", stop: f.after(900, "closed") }),
})
const upload = f.machine(
  { state: "sending", data: { sent: 0 } },
  {
    sending: f.on(f.data<{ sent: number }>, {
      send: f.task(
        { result: f.data<number>, progress: f.data<number> },
        {
          done: "sent",
          each: f.stay((_, sent) => ({ sent })),
          fail: "failed",
        },
      ),
      late: f.after(700, "failed"),
    }),
    sent: f.data<number>,
    failed: { retry: f.to("sending", () => ({ sent: 0 })) },
  },
)
const files = f.machine(
  { state: "open", data: { ids: ["a"], total: 0 } },
  {
    open: f.on(f.data<{ ids: readonly string[]; total: number }>, {
      add: f.stay((data, id: string) => ({
        ...data,
        ids: data.ids.includes(id) ? data.ids : [...data.ids, id],
      })),
      uploads: child(upload).each("ids", {
        done: {
          sent: f.stay(({ ids, total }, { id, value }) => ({
            ids: ids.filter((other) => other !== id),
            total: total + value,
          })),
        },
      }),
      close: "closed",
      done: when(({ total }) => total > 20, "closed"),
    }),
    closed: { reopen: f.to("open", () => ({ ids: ["a", "b"], total: 0 })) },
  },
)
const tour = f.machine("paused", {
  paused: { play: "active", resume: history("active"), wake: deadline(() => 900, "active") },
  active: nest("buffering", {
    buffering: { ready: "playing", timeout: f.after(600, "ended") },
    playing: { wait: "buffering", seek: "seeking" },
    seeking: { ready: "playing", wait: "buffering" },
  })({
    pause: "paused",
    finish: "ended",
    levels: watch<number>()({ each: "ended" }),
    draft: child(editor),
  }),
  ended: f.on(f.discard, { replay: "active" }),
})
const all = f.machine("idle", {
  idle: { run: f.to("running", () => [1, 2]) },
  running: f.on(f.data<readonly number[]>, {
    calls: batch<number>()((ids: readonly number[]) => ids, {
      done: f.to("held", (_, items) => items.map(({ value }) => value).join()),
      fail: "idle",
    }),
    more: f.stay((ids) => (ids.length < 4 ? [...ids, ids.length + 1] : ids)),
  }),
  held: f.on(f.data<string>, {
    lock: resource<string>()({
      key: () => 0,
      done: f.stay((text, receipt) => [text, receipt].join(":")),
      fail: "idle",
    }),
    feed: watch<number>()({ key: () => 0, each: f.stay((text, value) => [text, value].join(".")) }),
    leave: "idle",
  }),
})

const cases: Record<string, Case> = {
  lookup: { model: lookup, options: (desk) => ({ tasks: { find: service(desk) } }) },
  editor: { model: editor, options: (desk) => ({ tasks: { save: service(desk) } }) },
  video: {
    model: video,
    options: (desk) => ({ children: { controls: { tasks: { load: service(desk) } } } }),
  },
  files: {
    model: files,
    options: (desk) => ({
      children: {
        uploads: {
          initial: (id: string) => ({ state: "sending", data: { sent: id.length } }),
          tasks: {
            send(data: number, scope: { push: (value: number) => void }) {
              stream(desk)(data, scope)
              return service(desk)()
            },
          },
        },
      },
    }),
  },
  tour: {
    model: tour,
    options: (desk) => ({
      watch: { levels: stream(desk) },
      children: { draft: { tasks: { save: service(desk) } } },
    }),
  },
  all: {
    model: all,
    options: (desk) => ({
      tasks: { calls: service(desk), lock: service(desk), "lock.release": async () => {} },
      watch: { feed: stream(desk) },
    }),
  },
}

/** Every method a user could call now, on the actor and on its children. */
function methods({ send, children = {} }: View): ((value: unknown) => unknown)[] {
  const below = Object.values(children as Record<string, View | Map<unknown, View> | undefined>)
  const views = below.flatMap((view) =>
    !view ? [] : view instanceof Map ? [...view.values()] : [view],
  )
  return [...(Object.values(send) as ((value: unknown) => unknown)[]), ...views.flatMap(methods)]
}

type Way = "actor" | "component"
async function run(
  { model, options }: Case,
  { seed, way, limit }: { seed: number; way: Way; limit: number },
) {
  const next = random(seed)
  const pick = <A>(list: readonly A[]) => list[Math.floor(next() * list.length)]
  const desk: Desk = { jobs: [], streams: [] }
  const clock = virtualClock()
  const settings = { ...options(desk), clock, onError() {} } as never
  vi.spyOn(Date, "now").mockImplementation(() => clock.now)
  const recordings: Recording[] = []
  let view: () => View
  let leave: (() => void) | undefined
  let enter = () => {}
  if (way === "actor") {
    const app = f.actor(model as Any, settings)
    view = () => app.view as View
    recordings.push(record(app, { limit }))
  } else {
    // What every framework binding does: subscribe when it mounts, and maybe again later.
    const attach = (app: object) => {
      // Only a development build knows that it is the same component again.
      if (recordings.length && process.env.NODE_ENV !== "production") return () => {}
      const tape = record(app, { limit })
      recordings.push(tape)
      return process.env.NODE_ENV === "production" ? tape.stop : () => {}
    }
    const source = own(
      model as Any,
      { ...(settings as object), persist: { key: 0, attach } } as never,
    )
    view = () => source.get() as View
    enter = () => void (leave = source.subscribe(() => {}))
    enter()
  }
  for (let i = 0; i < 40; i++) {
    const roll = next()
    if (roll < 0.45) {
      try {
        pick(methods(view()))?.(pick(["a", "b", "cc", ""]))
      } catch {
        // The recording holds the throw.
      }
    } else if (roll < 0.65) clock.advance(Math.floor(next() * 450))
    else if (roll < 0.72) pick(desk.streams.slice(-3))?.(Math.floor(next() * 9))
    else if (roll < 0.76 && way === "component") {
      if (leave) leave = leave() as undefined
      else enter()
    } else {
      const job = pick(desk.jobs.slice(-4))
      if (next() < 0.75) job?.settle(Math.floor(next() * 9))
      else job?.fail(new Error("offline"))
      for (let turn = 0; turn < 6; turn++) await Promise.resolve()
    }
  }
  return { view: view(), recordings, mounted: way === "actor" || !!leave }
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown

for (const [name, item] of Object.entries(cases))
  for (const way of ["actor", "component"] as const)
    for (const build of ["development", "production"])
      test(`${name}: a recording of the ${way} takes the same steps again, in ${build}`, async () => {
        const seen = new Set<string>()
        for (let seed = 0; seed < 100; seed++) {
          vi.stubEnv("NODE_ENV", build)
          const { view, recordings, mounted } = await run(item, { seed, way, limit: 1000 })
          vi.stubEnv("NODE_ENV", "test")
          for (const recording of recordings) {
            const { sim, ...rest } = reproduce(item.model as Any, plain(recording) as Recording)
            expect({ seed, ...rest }).toEqual({ seed, status: "same" })
            for (const { event } of recording.steps) if (event) seen.add(event.type)
            if (recording !== recordings.at(-1) || !mounted) continue
            const { state, data } = sim.get()
            expect(plain({ state, data })).toEqual(plain({ state: view.state, data: view.data }))
          }
        }
        const { edges } = item.model as Any
        expect(
          [...new Set(edges.flatMap(({ event, automatic }) => (automatic ? [] : [event])))].filter(
            (event) => !seen.has(event),
          ),
        ).toEqual([])
      })
