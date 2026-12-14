import * as v from "valibot"
import * as persist from "../src/persist.js"
import { socket } from "./socket.js"

const closed = v.strictObject({ _tag: v.literal("closed"), bytes: v.pipe(v.number(), v.minValue(0)) })
const side = { state: v.variant("_tag", [v.strictObject({ _tag: v.literal("open") }), closed]) }

export const store = persist.tree(socket, {
  version: 1,
  state: v.variant("_tag", [
    v.strictObject({ _tag: v.literal("connected") }),
    v.strictObject({ _tag: v.literal("released"), reader: closed, writer: closed }),
    v.strictObject({ _tag: v.literal("cancelled") }),
  ]),
  children: { reader: side, writer: side },
})
