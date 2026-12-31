import * as f from "@understudy-build/fsm"
import * as r from "@understudy-build/fsm/resources"

/** The client makes the ID, and no two messages share one. */
export type Message = { readonly id: string; readonly text: string }
export type Outgoing = Message & { readonly room: string }
/** What the server said about a message. A refusal is an answer, so it is no failure of the wire. */
export type Receipt = { readonly id: string; readonly status: "sent" | "refused" }
/** One live connection. A reconnect makes another one, so nothing here survives a drop. */
export type Wire = {
  readonly listen: (room: string, receive: (message: Message) => void) => () => void
  readonly typing: (room: string) => void
  /** Aborting stops the wait for the answer. It cannot take the message back. */
  readonly post: (outgoing: Outgoing, options: { readonly signal: AbortSignal }) => Promise<Receipt>
}

/** `unsent` and `refused` are safe to send again. With `unknown`, only the server can tell. */
type Status = Receipt["status"] | "sending" | "unsent" | "unknown"
export type Post = Message & { readonly status: Status }
type Room = {
  readonly room: string
  readonly heard: readonly Message[]
  readonly posts: readonly Post[]
}

const connection = r.resource("connection", f.data<Wire>)
const repeatable: ReadonlySet<Status> = new Set(["unsent", "refused"])

function mark(room: Room, { id, status }: Pick<Post, "id" | "status">): Room {
  return { ...room, posts: room.posts.map((post) => (post.id === id ? { ...post, status } : post)) }
}

/** The machine decides what a drop means. The connection only says whether it is there. */
export const room = f.machine("away", {
  away: { enter: f.to("joined", (_, room: string) => ({ room, heard: [], posts: [] })) },
  joined: f.on(f.data<Room>, {
    leave: "away",
    // As long as the user is here: listen on each connection in turn.
    feed: r.watch(connection, f.data<Message>)(
      (wire, { input, push }) => wire.listen(input, push),
      {
        input: "room",
        each: f.stay((room, message) => ({ ...room, heard: [...room.heard, message] })),
      },
    ),
    // One moment: worthless later, so nobody misses it while offline.
    type: f.stay((room) => f.start({ hint: room.room }, room)),
    hint: r.call(connection)((wire, { input }) => wire.typing(input), {
      input: f.data<string>,
      unavailable: "ignore",
    }),
    // One write: each message is an intent of its own, and only the user sends one again.
    post: f.stay((room, { id, text }: Message) => {
      const others = room.posts.filter((post) => post.id !== id || !repeatable.has(post.status))
      if (others.some((post) => post.id === id)) return f.refuse("already posted")
      return f.start(
        { write: { id, text, room: room.room } },
        { ...room, posts: [...others, { id, text, status: "sending" }] },
      )
    }),
    write: r.call(connection)((wire, { input, signal }) => wire.post(input, { signal }), {
      input: f.data<Outgoing>,
      key: ({ id }) => id,
      done: f.stay(mark),
      // Without an answer nobody knows, unless it never started.
      fail: f.stay((room, { kind, input }) =>
        mark(room, { id: input.id, status: kind === "unavailable" ? "unsent" : "unknown" }),
      ),
    }),
  }),
})
