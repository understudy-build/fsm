// The close workflow needs one operation from delivery. It cannot queue another reply.
type Dependencies = {
  flush: (id: number) => Promise<"empty" | "sent" | "cancelled" | "failed">
  markClosed: (id: number) => void
}

export function closing({ flush, markClosed }: Dependencies) {
  const closing = new Set<number>()
  let disposed = false
  return {
    busy: (id: number) => closing.has(id),
    async close(id: number) {
      if (disposed || closing.has(id)) return
      closing.add(id)
      try {
        const outcome = await flush(id)
        if (!disposed && (outcome === "empty" || outcome === "sent")) markClosed(id)
      } finally {
        closing.delete(id)
      }
    },
    stop() {
      disposed = true
    },
  }
}
