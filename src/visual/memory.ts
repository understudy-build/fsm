const memory = "fsm-visual"
const place = "fsm-visual-edit"
/** The actor whose machine was saved just before the page reloaded. */
export function left(): string | undefined {
  try {
    const name = sessionStorage.getItem(place) ?? undefined
    sessionStorage.removeItem(place)
    return name
  } catch {
    return undefined
  }
}
export function leave(name: string) {
  try {
    sessionStorage.setItem(place, name)
  } catch {
    // The next page starts in Inspect.
  }
}

type Kept = { folded: boolean; height: number }
export function remembered(): Kept {
  try {
    const { folded, height } = JSON.parse(localStorage.getItem(memory) ?? "{}") as Partial<Kept>
    return { folded: folded === true, height: typeof height === "number" ? height : 55 }
  } catch {
    return { folded: false, height: 55 }
  }
}
export function remember(kept: Kept) {
  try {
    localStorage.setItem(memory, JSON.stringify(kept))
  } catch {
    // A page without storage forgets.
  }
}
