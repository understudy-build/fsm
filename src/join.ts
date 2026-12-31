import { type Members, declare } from "./children.js"
import { expand } from "./graph.js"
import type { Machine } from "./machine.js"
import { invalid, message } from "./model.js"
import type { RuntimeModel } from "./transition.js"

export interface Join<P extends Members = Members, D extends string = string> {
  readonly kind: "join"
  readonly [expand]: (context: never) => void
  readonly members: P
  readonly done: D
}

type CheckMembers<P extends Members> = {
  [K in keyof P]: P[K][0] extends Machine<
    infer S,
    infer _E,
    infer _O,
    infer _R,
    infer _T,
    infer _I,
    infer _P
  >
    ? readonly [P[K][0], S["state"]]
    : never
}

/** Wait for each named child to reach its selected state, in any order. */
export function join<const P extends Members, const D extends string>(
  members: P & CheckMembers<NoInfer<P>> & (keyof P extends never ? never : unknown),
  done: D,
): Join<P, D>
export function join(
  members: Record<string, readonly [RuntimeModel, string]>,
  done: string,
): unknown {
  const items = Object.entries(members).map(([name, [model, exit]]) => ({
    name,
    model,
    done: { [exit]: done },
  }))
  if (!items.length) invalid("Expected named join members")
  const register = declare((name) => {
    const event = name + ".done"
    return {
      members: items,
      targets: { [event]: done },
      finish(results) {
        return message(
          event,
          Object.fromEntries(items.map(({ name }) => [name, results[name]!.data])),
        )
      },
    }
  })
  return { kind: "join", members, done, [expand]: register }
}
