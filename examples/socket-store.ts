import * as v from "valibot"

import * as persist from "../src/persist.js"
import { socket } from "./socket.js"

const closed = v.strictObject({ bytes: v.pipe(v.number(), v.minValue(0)) })
const side = { states: { closed } }

export const store = persist.tree(socket, {
  version: 1,
  states: { released: v.strictObject({ reader: closed, writer: closed }) },
  children: { reader: side, writer: side },
})
