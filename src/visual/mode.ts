import type { Desk } from "./desk.js"
import type { Simulation } from "./simulation.js"

/** What the panel is for: following the app, trying events on a copy, or changing the source. */
export type Mode =
  | { readonly kind: "Inspect" }
  | ({ readonly kind: "Simulate" } & Simulation)
  | { readonly kind: "Edit"; readonly desk: Desk; fresh: boolean; reloaded: boolean }
