import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"

import * as f from "@understudy-build/fsm"
import { batch } from "@understudy-build/fsm/activities"
import { explore } from "@understudy-build/fsm/verify"

const upload = f.machine("sending", {
  sending: { files: batch(["a", "b"], { done: "sent", fail: "failed" }) },
  sent: {},
  failed: {},
})
const signals = []
const result = explore(upload, {
  events: [],
  tasks: { files: [{ value: 1 }] },
  invariants: {
    pending({ pending }) {
      if (pending.length) signals.push(new WeakRef(pending[0].signal))
      return true
    },
  },
})
assert.equal(result.status, "checked")
assert.ok(signals.length > 0)
// A WeakRef keeps its target alive until the end of the current job.
await setImmediate()
globalThis.gc()
for (const signal of signals) assert.equal(signal.deref(), undefined, "explore retained a batch")
