import { drafts } from "../examples/auto-save.js"
import { paymentMachine } from "../examples/payment.js"
import { search } from "../examples/search.js"
import { actor, machine, type TasksOf } from "../src/index.js"
import * as react from "../src/react.js"
import * as vue from "../src/vue.js"
import * as svelte from "../src/svelte.js"
import * as solid from "../src/solid.js"

const light = machine("off", { off: { toggle: "on" }, on: { toggle: "off" } })
const work: TasksOf<typeof drafts> = { saving: async () => {} }
const session = actor(drafts, { work })

export function useEditors() {
  const local = react.useMachine(drafts, {
    work: {
      async saving({ current }, { signal }) {
        current.toUpperCase()
        signal.throwIfAborted()
        // @ts-expect-error a draft is text
        current.toFixed()
      },
    },
  })
  const editors: (typeof local)[] = [
    vue.useMachine(drafts, { work }).value,
    svelte.useMachine(drafts, { work }).current,
    solid.useMachine(drafts, { work })(),
    react.useActor(session),
    vue.useActor(session).value,
    svelte.useActor(session).current,
    solid.useActor(session)(),
  ]
  local.actions.edit({ draft: "" })
  local.actions.retry?.()
  // @ts-expect-error only the failed state offers retry
  local.actions.retry()
  // @ts-expect-error an edit requires the draft
  local.actions.edit()
  // @ts-expect-error only the worker can finish a save
  local.actions["saving.done"]()
  // @ts-expect-error no deadline actions on a shared actor either
  vue.useActor(session).value.actions["editing.after"]()
  // @ts-expect-error a task needs its service
  react.useMachine(drafts)
  // @ts-expect-error the supplied work must cover saving
  solid.useMachine(drafts, { work: {} })
  // @ts-expect-error a machine that emits requires onOutput even without tasks
  svelte.useMachine(search)
  vue.useMachine(paymentMachine, {
    work: {
      paying: async () => "paid" as const,
      confirming: async () => ({ _tag: "paid" }) as const,
    },
    // @ts-expect-error payment also emits failures
    onOutput: { redirect() {} },
  })
  return editors
}

export function useLight() {
  react.useMachine(light).actions.toggle()
  vue.useMachine(light).value.actions.toggle()
  svelte.useMachine(light).current.actions.toggle()
  solid.useMachine(light)().actions.toggle()
  return react.useMachine(light, {
    watch: [
      {
        from: ["off"],
        run(state) {
          const tag: "off" = state._tag
          void tag
        },
      },
    ],
    each: {
      keys: () => [1],
      run(room) {
        room.toFixed()
      },
    },
  })
}
