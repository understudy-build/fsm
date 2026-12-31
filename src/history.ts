import { resume } from "./memory.js"

export type History<P extends string = string> = { readonly [resume]: P }
/** Resume the last leaf and its stored data. The first entry follows the group's initial path. */
export function history<const P extends string>(group: P): History<P> {
  return { [resume]: group }
}
