import type { Account, Filters } from "./domain.ts"

// Reads, invalidations and optimistic edits must address the same cached copies.
export function keys(account: Account) {
  const root = ["desk", account] as const
  const lists = [...root, "list"] as const
  const tickets = [...root, "ticket"] as const
  return {
    root,
    lists,
    tickets,
    counts: [...root, "counts"] as const,
    list: (filters: Filters) => [...lists, filters] as const,
    ticket: (id: number) => [...tickets, id] as const,
  }
}
