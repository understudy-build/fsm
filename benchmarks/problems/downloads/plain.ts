import type { Services, Shelf, Status } from "./spec.js"

type Transfer = { status: Status; bytes: number; request?: AbortController }

export function create({ open }: Services): Shelf {
  const transfers = new Map<string, Transfer>()

  function start(id: string, transfer: Transfer) {
    const request = new AbortController()
    transfer.request = request
    transfer.status = "running"
    const current = () => transfer.request === request
    const end = (status: Status) => {
      if (!current()) return
      delete transfer.request
      transfer.status = status
    }
    open(
      { id, from: transfer.bytes },
      {
        signal: request.signal,
        push(bytes) {
          if (current()) transfer.bytes += bytes
        },
      },
    ).then(
      () => end("done"),
      () => end("failed"),
    )
  }
  function halt(transfer: Transfer) {
    const { request } = transfer
    delete transfer.request
    request?.abort()
  }
  function pause(transfer: Transfer | undefined) {
    if (transfer?.status !== "running") return
    transfer.status = "paused"
    halt(transfer)
  }

  return {
    add(id) {
      if (transfers.has(id)) return
      const transfer: Transfer = { status: "running", bytes: 0 }
      transfers.set(id, transfer)
      start(id, transfer)
    },
    remove(id) {
      const transfer = transfers.get(id)
      if (!transfer) return
      transfers.delete(id)
      halt(transfer)
    },
    pause: (id) => pause(transfers.get(id)),
    resume(id) {
      const transfer = transfers.get(id)
      if (transfer?.status === "paused" || transfer?.status === "failed") start(id, transfer)
    },
    pauseAll() {
      for (const transfer of transfers.values()) pause(transfer)
    },
    see: () =>
      Object.fromEntries([...transfers].map(([id, { status, bytes }]) => [id, { status, bytes }])),
    stop() {
      for (const transfer of transfers.values()) halt(transfer)
    },
  }
}
