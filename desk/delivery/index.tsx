import { online } from "../browser.ts"
import { composer } from "./composer.tsx"
import { outbox, type Options } from "./outbox.ts"
import { panel } from "./panel.tsx"

function Viewer() {
  return <p class="notice">Viewer access · Sign in as an agent to reply.</p>
}

/** Drafts and queued messages of one identity in one account. Call once per session. */
export function delivery(options: Options) {
  const work = outbox({ ...options, online, storage: () => localStorage })
  return {
    Composer:
      options.user.role === "viewer" ? Viewer : composer({ ...work, refresh: options.refresh }),
    Outbox: panel({ ...work, account: options.account, user: options.user }),
    count: work.count,
    hasUnsent: work.hasUnsent,
    stop: work.stop,
    clear: work.clear,
  }
}
