// Only the visible page is materialized. Each account deliberately reuses the same ID range.
export const accounts = ["Aster", "Fern"] as const
export type Account = (typeof accounts)[number]
export const total = 10_000
export const first = 1042
const cases = [
  ["Nora Bell", "Change my address", "Can I change my shipping address before my order leaves?"],
  ["Eli Park", "Missing parcel", "My tracking link says delivered, but the parcel is missing."],
  ["Ada Reed", "Gift receipt", "Could you send me a receipt without the price?"],
  ["Kai Patel", "Exchange a size", "Can I exchange a medium for a large?"],
  ["Sam Lowe", "Delivery times", "Do you offer next-day shipping to London?"],
  ["Pia Liu", "Store credit", "Where do I find my store credit?"],
  ["Louis Chen", "Return label", "The return link has expired. Can you send another?"],
  ["Jo Meyer", "Missing invoice", "Could you email me a copy of the invoice?"],
] as const
export type Ticket = { id: number; name: string; subject: string; request: string }
export function sample(account: Account, record?: (event: string) => void) {
  let fault = false
  const sent = new Map<number, string[]>()
  const closed = new Set<number>()
  function ticket(id: number): Ticket {
    const [name, subject, request] =
      cases[(id - first + (account === "Aster" ? 0 : 5)) % cases.length]!
    return { id, name, subject, request }
  }
  return {
    account,
    ticket,
    closed,
    sent,
    fault: () => fault,
    toggle() {
      fault = !fault
    },
    async read(id: number, signal: AbortSignal) {
      signal.throwIfAborted()
      record?.(`read ${id}`)
      return ticket(id)
    },
    async post(id: number, { text, signal }: { text: string; signal: AbortSignal }) {
      record?.(`posting ${id}`)
      const fail = fault
      fault = false
      signal.throwIfAborted()
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", cancel)
          resolve()
        }, 650)
        function cancel() {
          clearTimeout(timer)
          record?.(`aborted ${id}`)
          reject(signal.reason)
        }
        signal.addEventListener("abort", cancel, { once: true })
      })
      signal.throwIfAborted()
      if (fail) {
        record?.(`failed ${id}`)
        throw Error("Offline")
      }
      sent.set(id, [...(sent.get(id) ?? []), text])
      record?.(`sent ${id}`)
    },
    markClosed(id: number) {
      closed.add(id)
      record?.(`closed ${id}`)
    },
  }
}
