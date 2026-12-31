import { actorOf } from "../facts.js"
import { record, type Recording } from "../inspect.js"
import { invalid, runtime } from "../model.js"
import type { RuntimeModel } from "../transition.js"
import { panel } from "./panel.js"

export type InspectOptions = {
  /** The port that `fsm-visual` listens on. */
  readonly port?: number
}
export type Inspector = { readonly close: () => void }

let current: Inspector | undefined

/**
 * Open the inspector over the page. Without an actor it shows all of them, which needs a development
 * build. Pass what `explain` takes to start at one actor, or a machine with a `recording` to step
 * through what happened elsewhere. It sends nothing anywhere.
 */
export function inspect(target?: object, options?: InspectOptions): Inspector
export function inspect(
  machine: object,
  options: InspectOptions & { readonly recording: Recording },
): Inspector
export function inspect(
  target?: object,
  { port = 4700, recording }: InspectOptions & { readonly recording?: Recording } = {},
): Inspector {
  if (typeof document === "undefined") return { close() {} }
  const machine = target && runtime in target ? (target as RuntimeModel) : undefined
  if (machine && !recording) invalid("Pass inspect a running actor, or a machine with a recording")
  if (recording && !machine) invalid("Pass inspect the machine that the recording came from")
  let scope = target && !machine ? actorOf(target) : undefined
  if (target && !machine && !scope) {
    // A production actor has no history until someone records it.
    record(target)
    scope = actorOf(target)
  }
  current?.close()
  const made = panel({ port, scope })
  if (machine) made.play(machine, { recording: recording!, name: "Recording" })
  const inspector: Inspector = {
    close() {
      made.close()
      if (current === inspector) current = undefined
    },
  }
  current = inspector
  return inspector
}
