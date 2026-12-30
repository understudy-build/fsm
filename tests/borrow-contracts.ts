import { child, group, nest } from "../src/compose.js"
import * as f from "../src/index.js"
import { simulate } from "../src/verify.js"

type Link = { readonly send: (text: string) => Promise<number> }
const link = f.resource("link", f.data<Link>)
const row = f.resource("row", { key: f.data<number>, value: f.data<{ focus: () => void }> })
const links = f.slot<Link>()
const rows: f.Supply<{ focus: () => void }, number> = {
  get: () => undefined,
  subscribe: () => () => {},
}

const chat = f.machine(
  { state: "on", data: { sent: 0 } },
  {
    on: f.on(f.data<{ sent: number }>, {
      say: f.stay((data, text: string) => f.start({ write: text }, data)),
      write: link.call((link, { input }) => link.send(input), {
        input: f.data<string>,
        done: f.stay((_, sent) => ({ sent: sent satisfies number })),
        fail: f.stay((data, fault) => {
          // Each kind has its own fields, and all carry the input of the call.
          const why: string =
            fault.kind === "failed"
              ? String(fault.cause)
              : (fault.kind satisfies "lost" | "unavailable")
          return { sent: data.sent + fault.input.length + why.length }
        }),
      }),
    }),
  },
)

export function bindings() {
  f.actor(chat, { resources: { link: links } })
  // @ts-expect-error the machine needs a link
  f.actor(chat)
  // @ts-expect-error the machine needs a link
  f.actor(chat, {})
  // @ts-expect-error the machine names no such resource
  f.actor(chat, { resources: { link: links, wire: links } })
  // @ts-expect-error a slot of something else
  f.actor(chat, { resources: { link: f.slot<number>() } })
  // @ts-expect-error the value itself has no lifetime
  f.actor(chat, { resources: { link: { send: async () => 1 } } })
  // @ts-expect-error calls bring their function, so the owner binds none
  f.actor(chat, { resources: { link: links }, tasks: { write: async () => 1 } })
  const parent = f.machine("up", { up: { inner: child(chat) } })
  f.actor(parent, { children: { inner: { resources: { link: links } } } })
  // @ts-expect-error the child needs its link
  f.actor(parent, { children: { inner: {} } })
}

export function starts() {
  const step = chat.next.say("hi")
  const names: readonly string[] | undefined = step.starts?.map(({ name }) => name)
  // @ts-expect-error a call is no event
  chat.next.write("hi")
  f.machine("on", {
    // @ts-expect-error the state has no such call
    on: { go: f.stay(() => f.start("ring", undefined)) },
  })
  f.machine("on", {
    // @ts-expect-error the call takes text
    on: { go: f.stay(() => f.start({ ring: 1 }, undefined)), ring: f.call((text: string) => text) },
  })
  f.machine("on", {
    // @ts-expect-error the call needs its text
    on: { go: f.stay(() => f.start("ring", undefined)), ring: f.call((text: string) => text) },
  })
  f.machine("on", {
    // @ts-expect-error a task runs with its state, so no step starts it
    on: {
      go: f.stay(() => f.start("load", undefined)),
      load: f.task({ done: "off", fail: "off" }),
    },
    off: {},
  })
  f.machine("off", {
    // @ts-expect-error the destination has no such call, though another state does
    off: { go: f.to("on", () => f.start("ring", undefined)), ring: f.call(() => {}) },
    on: {},
  })
  f.machine("off", {
    off: { go: f.to("on", () => f.start("ring", undefined)) },
    pages: group({ on: {} }, { ring: f.call(() => {}) }),
  })
  return names
}

export function keyed() {
  const list = f.machine("on", {
    on: {
      go: f.stay((_, id: number) => f.start({ focus: id }, undefined)),
      focus: row.call((row) => row.focus(), { input: f.data<number>, at: (id) => id }),
    },
  })
  f.actor(list, { resources: { row: rows } })
  // @ts-expect-error one slot cannot tell rows apart
  f.actor(list, { resources: { row: f.slot<{ focus: () => void }>() } })
  // @ts-expect-error the call must say which row
  row.call((row) => row.focus())
  // @ts-expect-error an option does not replace the key
  row.call((row) => row.focus(), { input: f.data<number> })
  // @ts-expect-error the key of a row is a number
  row.call((row) => row.focus(), { input: f.data<string>, at: (id) => id })
  // @ts-expect-error there is only one link
  link.call((link, { input }) => link.send(input), { input: f.data<string>, at: (id) => id })
  f.on(f.data<{ target: number; name: string }>, {
    focus: row.run(async (row) => row.focus(), {
      input: "target",
      at: (id) => id satisfies number,
      done: "off",
      fail: "off",
    }),
    see: row.watch()((row) => row.focus(), { input: "target", at: (id) => id }),
    // @ts-expect-error a name is no key of a row
    miss: row.watch()((row) => row.focus(), { input: "name", at: (id) => id }),
  })
}

export function durations() {
  f.machine("on", {
    on: {
      ask: link.run((link) => link.send("a"), {
        done: f.to("off", (_, sent) => sent satisfies number),
        fail: f.to("lost", (_, fault) => fault satisfies f.Fault),
      }),
    },
    off: f.data<number>,
    lost: f.data<f.Fault>,
  })
  // @ts-expect-error a request that a state waits for can fail
  link.run((link) => link.send("a"), { done: "off" })
  // @ts-expect-error only fail or restart
  link.run((link) => link.send("a"), { done: "off", fail: "off", onLoss: "wait" })
  // @ts-expect-error pushed values need somewhere to go
  link.watch<number>()((_, { push }) => push(1), {})
  // @ts-expect-error without a route there is nothing to push to
  link.watch()((_, { push }) => push(), {})
  // A subscription can always fail. Without a route the failure goes to onError.
  link.watch()((_, { fail }) => fail("gone"), {})
  f.machine(
    { state: "on", data: { room: "" } },
    {
      on: f.on(f.data<{ room: string }>, {
        hear: link.watch<number>()(
          (link, { input, push, get, signal, after }) => {
            void link.send((input satisfies string) + get().room + signal.aborted)
            after(5, 1)
            // @ts-expect-error the subscription pushes numbers
            push("1")
          },
          { input: "room", each: f.to("off", (_, count) => count satisfies number) },
        ),
      }),
      off: f.data<number>,
    },
  )
  f.on(f.data<{ room: string }>, {
    // @ts-expect-error the state has no such field
    miss: link.watch<number>()((_, { push }) => push(1), { input: "rom", each: "off" }),
  })
}

type Editing = { readonly notice?: { readonly kind: "invalid" | "problem" } }
const field = f.resource("field", f.data<{ focus: () => void }>)

/** What a call says about its moment: whether it still matters, and whether missing it is a failure. */
export function moments() {
  const form = f.machine(
    { state: "on", data: {} },
    {
      on: f.on(f.data<Editing>, {
        submit: f.stay(() => f.start("focus", { notice: { kind: "invalid" as const } })),
        type: f.stay((data, text: string) => f.start({ hint: text }, data)),
        focus: field.call((field) => field.focus(), {
          when: ({ notice }) => notice?.kind === "invalid",
        }),
        hint: link.call((link, { input }) => link.send(input), {
          input: f.data<string>,
          unavailable: "ignore",
          fail: f.stay((data, fault) => {
            fault.kind satisfies "lost" | "failed"
            fault.input satisfies string
            return data
          }),
        }),
      }),
    },
  )
  // Both kinds of work ask the actor for what they borrow.
  f.actor(form, { resources: { field: f.slot<{ focus: () => void }>(), link: links } })
  // @ts-expect-error the hint still needs a link, even when it may be empty
  f.actor(form, { resources: { field: f.slot<{ focus: () => void }>() } })
  f.on(f.data<Editing>, {
    focus: field.call((field) => field.focus(), {
      // @ts-expect-error the state stores no error
      when: ({ error }) => error,
    }),
  })
  // @ts-expect-error absence is a failure or ignored
  field.call((field) => field.focus(), { unavailable: "wait" })
  // @ts-expect-error a request waits, so nothing can be unavailable to it
  link.run((link) => link.send(""), { done: "off", fail: "off", unavailable: "ignore" })
  // @ts-expect-error a field cannot blur
  field.call((field) => field.blur())
  // @ts-expect-error a call without an input receives none
  link.call((link, { input }) => link.send(input))
  // @ts-expect-error the call takes a number
  link.call((link, { input }) => link.send(input), { input: f.data<number> })
  f.machine("on", {
    // @ts-expect-error a call without an input takes none
    on: { go: f.stay(() => f.start({ focus: 1 }, undefined)), focus: field.call(() => {}) },
  })
  f.machine("on", {
    // @ts-expect-error a misspelled option
    on: { focus: field.call((field) => field.focus(), { unavailabel: "ignore" }) },
  })
  f.machine("on", {
    // @ts-expect-error a call without a resource has nothing to miss
    on: { ring: f.call(() => {}, { unavailable: "ignore" }) },
  })
}

/** A resource keeps its own name, even one that the machine uses for something else. */
export function names() {
  type Lamp = { readonly blink: (times: number) => Promise<string> }
  const signal = f.resource("signal", f.data<Lamp>)
  const input = f.resource("input", f.data<Lamp>)
  const lamps = f.machine("on", {
    on: {
      go: f.stay(() => f.start({ flash: 2 }, undefined)),
      flash: signal.call(
        (lamp, { signal, input }) => {
          signal satisfies AbortSignal
          return lamp.blink(input)
        },
        { input: f.data<number> },
      ),
      glow: input.watch()((lamp, { signal }) => void lamp.blink(Number(signal.aborted)), {}),
    },
  })
  const lamp = f.slot<Lamp>()
  f.actor(lamps, { resources: { signal: lamp, input: lamp } })
  // @ts-expect-error the machine needs both
  f.actor(lamps, { resources: { signal: lamp } })
}

/** Two declarations can name one resource and use different parts of it. */
export function parts() {
  type Reader = { readonly read: () => string }
  type Writer = { readonly write: (text: string) => void }
  const reader = f.resource("file", f.data<Reader>)
  const writer = f.resource("file", f.data<Writer>)
  const editor = f.machine("on", {
    on: { load: reader.call((file) => file.read()), save: writer.call((file) => file.write("")) },
  })
  f.actor(editor, { resources: { file: f.slot<Reader & Writer>() } })
  // @ts-expect-error saving needs a file that it can write
  f.actor(editor, { resources: { file: f.slot<Reader>() } })
}

export function nested() {
  const say = link.call((link, { input }) => link.send(input), { input: f.data<string> })
  const tabs = f.machine("tabs", {
    tabs: nest("one", {
      one: { go: f.stay(() => f.start({ say: "hi" }, undefined)), say },
    })(),
  })
  const pages = f.machine("page", {
    pages: group({ page: { go: f.stay(() => f.start({ say: "hi" }, undefined)) } }, { say }),
  })
  f.actor(tabs, { resources: { link: links } })
  f.actor(pages, { resources: { link: links } })
  // @ts-expect-error a nested state borrows like any other
  f.actor(tabs)
  // @ts-expect-error so does a group
  f.actor(pages)
}

export function simulation() {
  const sim = simulate(chat)
  sim.withdraw("link")
  sim.lend("link")
  sim.job("write").resolve(1)
  // @ts-expect-error the machine names no such resource
  sim.withdraw("wire")
  // @ts-expect-error the write returns a count
  sim.job("write").resolve("1")
}
