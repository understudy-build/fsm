import { expect } from "vitest"

// Takes every step of a model on real actors. A situation costs one actor for each way out of it, so
// an actor that has arrived goes on through steps that nobody has taken yet.

type Edge<World, Action> = { readonly action: Action; readonly to: Situation<World, Action> }
type Situation<World, Action> = {
  readonly world: World
  /** The shortest way here. */
  readonly way: readonly Edge<World, Action>[]
  /** The steps out of here that no actor has taken. */
  readonly untried: Edge<World, Action>[]
}
type Model<World, Action> = {
  readonly first: World
  readonly actions: readonly Action[]
  /** Nothing when the action has no meaning in this situation. */
  readonly next: (world: World, action: Action) => World | undefined
}

/** Every situation of the model, the nearest first. */
function explore<World, Action>({ first, actions, next }: Model<World, Action>) {
  const found = new Map<string, Situation<World, Action>>()
  const visit = (world: World, way: () => readonly Edge<World, Action>[]) => {
    const key = JSON.stringify(world)
    const known = found.get(key)
    if (known) return known
    const situation: Situation<World, Action> = { world, way: way(), untried: [] }
    found.set(key, situation)
    return situation
  }
  visit(first, () => [])
  // A map also visits what is added during the loop.
  for (const { world, way, untried } of found.values())
    for (const action of actions) {
      const after = next(world, action)
      if (!after) continue
      const edge: { action: Action; to?: Situation<World, Action> } = { action }
      edge.to = visit(after, () => [...way, edge as Edge<World, Action>])
      untried.push(edge as Edge<World, Action>)
    }
  return [...found.values()]
}

type Compared = { readonly seen: object; readonly wanted: object }
/** Returns how many situations the model has, once an actor has agreed with every step. */
export async function walk<World, Action>({
  actor,
  ...model
}: Model<World, Action> & {
  /** Start an actor, and return what takes one step on both sides. */
  readonly actor: () => (from: World, action: Action, to: World) => Compared | Promise<Compared>
}) {
  const situations = explore(model)
  for (const { way, untried } of situations)
    while (untried.length > 0) {
      const take = actor()
      const path = [...way]
      let at = situations[0]!
      for (
        let edge = path.shift() ?? at.untried.pop();
        edge;
        edge = path.shift() ?? at.untried.pop()
      ) {
        const { action, to } = edge
        const taken = take(at.world, action, to.world)
        // An await lets replies cross, so only a step that asks for one gets it.
        const { seen, wanted } = taken instanceof Promise ? await taken : taken
        // A deep comparison of every step would take minutes.
        if (JSON.stringify(seen) !== JSON.stringify(wanted))
          expect(seen, JSON.stringify({ from: at.world, action })).toEqual(wanted)
        at = to
      }
    }
  return situations.length
}

/** Let replies cross the promises between a service and its actor. */
export const flush = () => new Promise((resolve) => setImmediate(resolve))
