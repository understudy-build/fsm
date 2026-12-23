import type { Edge, Edit, Graph, Request, Work } from "../graph.js"

class Malformed extends Error {}

type Read<A> = (value: unknown, at: string) => A
const text: Read<string> = (value, at) => {
  if (typeof value === "string") return value
  throw new Malformed(`${at} is not a string.`)
}
const list =
  <A>(read: Read<A>): Read<A[]> =>
  (value, at) => {
    if (Array.isArray(value)) return value.map((item, i) => read(item, `${at}[${i}]`))
    throw new Malformed(`${at} is not a list.`)
  }
const one =
  <const A extends string>(...options: readonly A[]): Read<A> =>
  (value, at) => {
    const found = options.find((option) => option === value)
    if (found !== undefined) return found
    throw new Malformed(`${at} is none of ${options.join(", ")}.`)
  }
function record(value: unknown, at: string): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>
  throw new Malformed(`${at} is not an object.`)
}
const object =
  <A>(fields: { readonly [K in keyof A]: Read<A[K]> }): Read<A> =>
  (value, at) => {
    const source = record(value, at)
    return Object.fromEntries(
      Object.entries<Read<unknown>>(fields).map(([name, read]) => [
        name,
        read(source[name], `${at}.${name}`),
      ]),
    ) as A
  }

const edge = object<Omit<Edge, "sender">>({
  from: text,
  event: text,
  to: text,
  kind: one("enter", "stay"),
})
const sender = one("work", "rule")
const graph = object<Graph>({
  initial: text,
  states: list(text),
  groups: (value, at) =>
    Object.fromEntries(
      Object.entries(record(value, at)).map(([name, states]) => [
        name,
        list(text)(states, `${at}.${name}`),
      ]),
    ),
  edges: list((value, at) => {
    const { sender: given } = record(value, at)
    return { ...edge(value, at), ...(given !== undefined && { sender: sender(given, at) }) }
  }),
  work: list(
    object<Work>({
      state: text,
      name: text,
      kind: one("task", "timer", "watch", "child", "region"),
    }),
  ),
})

type Fields<K extends Edit["kind"]> = {
  readonly [F in Exclude<keyof Extract<Edit, { kind: K }>, "kind">]: Read<string>
}
const edits: { readonly [K in Edit["kind"]]: Fields<K> } = {
  "add state": { state: text, from: text, event: text },
  "rename state": { state: text, name: text },
  "remove state": { state: text },
  "add event": { from: text, event: text, to: text },
  "retarget event": { from: text, event: text, to: text, next: text },
  "remove event": { from: text, event: text },
}
const edit: Read<Edit> = (value, at) => {
  const kind = one(...(Object.keys(edits) as Edit["kind"][]))(record(value, at).kind, `${at}.kind`)
  return { kind, ...object<object>(edits[kind])(value, at) } as Edit
}

/** Read a request of the page, or say what is wrong with it. */
export function decode(json: string): Request | string {
  try {
    const value: unknown = JSON.parse(json)
    const { pick, write } = record(value, "request")
    return {
      ...object<Pick<Request, "graph" | "edits">>({ graph, edits: list(edit) })(value, "request"),
      ...(pick !== undefined && { pick: text(pick, "request.pick") }),
      ...(write !== undefined && { write: text(write, "request.write") }),
    }
  } catch (cause) {
    if (cause instanceof Malformed || cause instanceof SyntaxError) return cause.message
    throw cause
  }
}
