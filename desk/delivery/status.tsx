import type * as f from "@understudy-build/fsm"
import { source, type Source } from "@understudy-build/fsm/dom"

import { Icon } from "../icons.tsx"
import type { workflow } from "./workflow.ts"

type Props = { view: f.ViewOf<typeof workflow>; online: Source<boolean> }

/** What is happening to a queued message. A draft has nothing to report. */
export function Status({ view, online }: Props) {
  const connected = source(online)
  const problem = view.state === "conflict" || view.state === "failed"
  const uncertain = view.state !== "draft" && view.state !== "sending" && view.data.uncertain
  const icon = view.match({
    draft: () => "",
    held: () => "clock",
    waiting: () => "clock",
    sending: () => "send",
    conflict: () => "alert",
    failed: () => "alert",
  })
  const text = view.match({
    draft: () => "",
    held: () => "Sending in a few seconds",
    waiting: ({ data }) =>
      !connected
        ? "Offline. Sends when you reconnect."
        : data.delay
          ? "Can’t reach the desk. Trying again shortly."
          : "Sending…",
    sending: () => "Sending…",
    conflict: () => "This ticket changed after you wrote. Review it, then choose.",
    failed: ({ data }) => data.problem.message,
  })
  return (
    <span class={problem ? "delivery-status problem" : "delivery-status"} role="status">
      {icon && <Icon name={icon} />}
      <span>
        {text}
        {uncertain && (
          <small>It may already have arrived. Check the conversation before you edit it.</small>
        )}
      </span>
    </span>
  )
}
