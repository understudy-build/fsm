import type * as f from "@understudy-build/fsm"
import * as r from "@understudy-build/fsm/resources"
import * as v from "valibot"

import type { Message, Receipt, Wire } from "./room.js"

/** The part of a socket that a connection needs. */
export type Socket = { readonly send: (frame: string) => void; readonly close: () => void }
export type Dial = (on: {
  readonly open: () => void
  readonly frame: (data: string) => void
  readonly close: () => void
}) => Socket

const Frame = v.pipe(
  v.string(),
  v.parseJson(),
  v.variant("type", [
    v.object({ type: v.literal("message"), room: v.string(), id: v.string(), text: v.string() }),
    v.object({ type: v.picklist(["sent", "refused"]), id: v.string() }),
  ]),
)
type Frame = v.InferOutput<typeof Frame>

/** What one open socket can do. A drop leaves its posts unanswered, since nobody knows their fate. */
function open(send: (frame: object) => void) {
  const rooms = new Map<string, Set<{ readonly receive: (message: Message) => void }>>()
  const waiting = new Map<string, (receipt: Receipt) => void>()
  const wire: Wire = {
    listen(room, receive) {
      const members = rooms.get(room) ?? new Set()
      rooms.set(room, members)
      const member = { receive }
      // Everyone in a room shares one subscription on the socket.
      if (!members.size) send({ type: "join", room })
      members.add(member)
      return () => {
        if (members.delete(member) && !members.size) send({ type: "leave", room })
      }
    },
    typing: (room) => send({ type: "typing", room }),
    post({ room, id, text }, { signal }) {
      return new Promise((resolve) => {
        waiting.set(id, resolve)
        signal.addEventListener(
          "abort",
          () => {
            if (waiting.get(id) === resolve) waiting.delete(id)
          },
          { once: true },
        )
        send({ type: "post", room, id, text })
      })
    },
  }
  function receive(frame: Frame) {
    if (frame.type === "message") {
      const { id, text } = frame
      const members = rooms.get(frame.room)
      for (const member of Array.from(members ?? []))
        if (members?.has(member)) member.receive({ id, text })
      return
    }
    const { id, type: status } = frame
    waiting.get(id)?.({ id, status })
    waiting.delete(id)
  }
  return { wire, receive }
}

/** Keep one connection open and lend it to any number of rooms. Only `stop` closes it for good. */
export function connect({ dial, clock }: { dial: Dial; clock: f.Clock }) {
  const connection = r.slot<Wire>()
  let end: () => void
  function start() {
    let state: "dialing" | "open" | "closed" = "dialing"
    let revoke: (() => void) | undefined
    const { wire, receive } = open((frame) => {
      // A room leaves after its socket has gone. There is nobody left to tell.
      if (state === "open") socket.send(JSON.stringify(frame))
    })
    function close() {
      state = "closed"
      revoke?.()
    }
    function drop() {
      if (state === "closed") return
      end = clock.schedule(1_000, start)
      close()
    }
    const socket = dial({
      open() {
        if (state !== "dialing") return
        state = "open"
        revoke = connection.attach(wire)
      },
      frame(data) {
        if (state !== "open") return
        const frame = v.safeParse(Frame, data)
        if (frame.success) return receive(frame.output)
        // It may have been the answer to a post, so this connection can no longer be trusted.
        drop()
        socket.close()
      },
      close: drop,
    })
    end = () => {
      close()
      socket.close()
    }
  }
  start()
  return {
    connection: connection satisfies r.Supply<Wire>,
    stop: () => end(),
  }
}
