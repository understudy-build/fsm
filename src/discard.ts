import type { Proposal } from "./author.js"
import { shape } from "./edge.js"

/** Enter without keeping the incoming value. */
export type Discard = { readonly [shape]: { readonly discard: true } }
export const discard: Discard = /* @__PURE__ */ (() =>
  Object.freeze({
    [shape]: {
      discard: true as const,
      parse(step: Proposal) {
        delete step.data
        return step
      },
    },
  }))()
