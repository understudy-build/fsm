import { on, actor, machine } from "../src/index.js"

const light = machine({
  initial: "off",
  states: { off: { toggle: "on" }, on: { toggle: "off" } },
})

export function makeLamp() {
  const signals: AbortSignal[] = []
  const lamp = actor(light, {
    work: on({
      off: (_, { signal }) => {
        signals.push(signal)
      },
      on: (_, { signal }) => {
        signals.push(signal)
      },
    }),
  })
  return { lamp, signals, active: () => signals.filter((signal) => !signal.aborted).length }
}
