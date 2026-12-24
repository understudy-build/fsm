import { watch } from "../src/activities.js"
import { actor, machine } from "../src/index.js"

const light = machine("off", {
  off: { toggle: "on", idle: watch({}) },
  on: { toggle: "off", lit: watch({}) },
})

export function makeLamp() {
  const signals: AbortSignal[] = []
  const track = (_: unknown, { signal }: { signal: AbortSignal }) => {
    signals.push(signal)
  }
  const lamp = actor(light, {
    run: "observed",
    watch: { idle: track, lit: track },
  })
  return { lamp, signals, active: () => signals.filter((signal) => !signal.aborted).length }
}
