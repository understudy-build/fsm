export const online = {
  get: () => navigator.onLine,
  subscribe(notify: () => void) {
    window.addEventListener("online", notify)
    window.addEventListener("offline", notify)
    return () => {
      window.removeEventListener("online", notify)
      window.removeEventListener("offline", notify)
    }
  },
}

export function viewport(condition: string) {
  const breakpoint = matchMedia(condition)
  return {
    get: () => breakpoint.matches,
    subscribe(notify: () => void) {
      breakpoint.addEventListener("change", notify)
      return () => breakpoint.removeEventListener("change", notify)
    },
  }
}
