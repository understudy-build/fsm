// Both syntax trees describe just the statements that change the next
// destination. Expressions and declarations remain in their original trees.
type Step<N> =
  | { kind: "sequence"; body: readonly N[] }
  | { kind: "if"; yes: N; no: N | undefined }
  | { kind: "switch"; clauses: readonly N[]; hasDefault: boolean }
  | { kind: "break" | "stop" }

type Link<N> = { next: N | undefined; through: boolean; breaks: boolean }

// Link backwards so a break skips the remaining cases, while the last
// statement in a case continues into the next label. Both consumers walk
// the result forwards, once per statement, even when paths join.
export function routes<N>(root: N, describe: (node: N) => Step<N> | undefined) {
  const links = new Map<N, Link<N>>()
  const order: N[] = []
  type Targets = { next: N | undefined; exit: N | undefined }
  function link(node: N, targets: Targets): Link<N> {
    const step = describe(node)
    let { next } = targets
    let through = true
    let breaks = false
    if (step?.kind === "break") {
      next = targets.exit
      through = false
      breaks = true
    } else if (step?.kind === "stop") {
      next = undefined
      through = false
    } else if (step?.kind === "if") {
      const no = step.no ? link(step.no, targets) : undefined
      const yes = link(step.yes, targets)
      through = yes.through || (no?.through ?? true)
      breaks = yes.breaks || !!no?.breaks
    } else if (step?.kind === "switch") {
      let label = next
      through = !step.hasDefault
      for (let i = step.clauses.length - 1; i >= 0; i--) {
        const clause = step.clauses[i]!
        const path = link(clause, { next: label, exit: next })
        if (path.breaks || (i === step.clauses.length - 1 && path.through)) through = true
        label = clause
      }
    } else if (step?.kind === "sequence") {
      let following = next
      for (let i = step.body.length - 1; i >= 0; i--) {
        const child = step.body[i]!
        const path = link(child, { next: following, exit: targets.exit })
        breaks = path.breaks || (path.through && breaks)
        through = path.through && through
        following = child
      }
    }
    const edge = { next, through, breaks }
    links.set(node, edge)
    order.push(node)
    return edge
  }
  link(root, { next: undefined, exit: undefined })
  return { links, order: order.reverse() }
}
