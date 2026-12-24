/** What a machine declares, as plain names. The page draws it, and the tool finds its source with it. */
export type Graph = {
  readonly initial: string
  readonly states: readonly string[]
  /** The states of each group, by its name. */
  readonly groups: Readonly<Record<string, readonly string[]>>
  readonly edges: readonly Edge[]
  readonly work: readonly Work[]
}
export type Edge = {
  readonly from: string
  readonly event: string
  readonly to: string
  readonly kind: "enter" | "stay"
  /** Who sends it, when no user can: a reply, a timer, or a rule that the machine tries by itself. */
  readonly sender?: "work" | "rule"
}
/** A task, timer, stream, child or region that a state runs. */
export type Work = { readonly state: string; readonly name: string; readonly kind: WorkKind }
export type WorkKind = "task" | "timer" | "watch" | "child" | "region"

/** One change to a machine. States and groups go by the names that the machine reports. */
export type Edit =
  /** A state nobody enters does not compile, so a new one comes with the event that leads to it. */
  | {
      readonly kind: "add state"
      readonly state: string
      readonly from: string
      readonly event: string
    }
  | { readonly kind: "rename state"; readonly state: string; readonly name: string }
  | { readonly kind: "remove state"; readonly state: string }
  | {
      readonly kind: "add event"
      readonly from: string
      readonly event: string
      readonly to: string
    }
  | {
      readonly kind: "retarget event"
      readonly from: string
      readonly event: string
      readonly to: string
      readonly next: string
    }
  | { readonly kind: "remove event"; readonly from: string; readonly event: string }

/** Where a fact stands in the source. `fixed` says why the diagram cannot change it. */
export type Place = { readonly line: number; readonly fixed?: string }
/** The source of a machine. Each row is a state or a group, with the events it declares itself. */
export type Source = Place & {
  readonly rows: Readonly<Record<string, SourceRow>>
}
export type SourceRow = Place & {
  /** Why no event can be added. */
  readonly closed?: string
  readonly events: Readonly<Record<string, SourceEvent>>
}
export type SourceEvent = Place & {
  /** The declaration behind it. The replies of a task go when the task goes. */
  readonly name: string
  /** Why each destination cannot move. A destination that is absent can. */
  readonly pinned: Readonly<Record<string, string>>
}

/** What the compiler says about an edit, on the state or event that it names. */
export type Fault = {
  /** What the library says about its machine, or the first line of the compiler. */
  readonly message: string
  readonly detail: string
  readonly file: string
  readonly line: number
  readonly state?: string
  readonly event?: string
}
export type Request = {
  readonly graph: Graph
  /** Which source to edit, when several machines look the same. */
  readonly pick?: string
  readonly edits: readonly Edit[]
  /** The version that the developer has reviewed. Its presence asks to write the file. */
  readonly write?: string
}
export type Draft = {
  readonly status: "open"
  readonly id: string
  readonly name: string
  readonly file: string
  /** A link that opens the file in an editor, with `{line}` in place of the line. */
  readonly link: string
  /** Changes with the file on disk and with the edits. */
  readonly version: string
  readonly written: boolean
  readonly graph: Graph
  readonly source: Source
  readonly faults: readonly Fault[]
  readonly diff: string
  /** The first edit that could not be made, with everything after it left out. */
  readonly refused?: { readonly index: number; readonly why: string }
}
export type Response =
  | Draft
  | { readonly status: "missing"; readonly why: string }
  | {
      readonly status: "several"
      readonly choices: readonly { readonly id: string; readonly name: string }[]
    }
  | { readonly status: "failed"; readonly why: string }
