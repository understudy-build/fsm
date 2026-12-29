import { isUtf8 } from "node:buffer"
import { createHash } from "node:crypto"
import {
  accessSync,
  chmodSync,
  constants,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join, relative, sep } from "node:path"

import type { Draft, Fault, Graph, Request, Response } from "../graph.js"
import type { Compiler, Complaint } from "./compiler.js"
import { diff } from "./diff.js"
import { lineOf, read, type Found } from "./read.js"
import { agree, change, locate, Refusal, sourceOf } from "./write.js"

const script = /(?<!\.d)\.[mc]?tsx?$/
const skipped = /^(node_modules|dist|build|out|coverage|\..*)$/

type Options = {
  readonly root: string
  /** The link that opens an editor, with `{file}` and `{line}` in it. */
  readonly editor: string
}
type Candidate = { readonly file: string; readonly found: Found; readonly id: string }

/** The machines of one directory. Nothing outside it is read as a machine, and nothing is written there. */
export function project(compiler: Compiler, { root: given, editor }: Options) {
  const root = realpathSync(given)
  /** The real path of a file, or undefined when a link leads out of the project. */
  function own(path: string) {
    const real = realpathSync(path)
    return real.startsWith(root + sep) ? real : undefined
  }
  function* files(directory = root): Generator<string> {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!skipped.test(entry.name)) yield* files(path)
      } else if ((script.test(path) || path.endsWith(".json")) && own(path)) yield path
    }
  }

  let seen = new Map<string, string>()
  /** Tell the compiler what changed on disk since the last request. */
  function refresh(): string[] {
    const now = new Map(
      Array.from(files(), (file) => {
        const { mtimeMs, size } = statSync(file)
        return [file, `${mtimeMs} ${size}`]
      }),
    )
    const changes = {
      changed: [...now.keys()].filter((file) => seen.has(file) && seen.get(file) !== now.get(file)),
      created: [...now.keys()].filter((file) => !seen.has(file)),
      deleted: [...seen.keys()].filter((file) => !now.has(file)),
    }
    const all = Object.values(changes).flat()
    if (all.length) prior = undefined
    if (seen.size && all.length)
      compiler.refresh(all.some((file) => file.endsWith(".json")) ? "all" : changes)
    seen = now
    return [...now.keys()].filter((file) => script.test(file))
  }

  function candidates(graph: Graph, files: readonly string[]): Candidate[] {
    // A state can be built elsewhere, but the file of a machine names most of them.
    const names = graph.states.map((state) => state.slice(state.lastIndexOf(".") + 1))
    const list = files.flatMap((file) => {
      const text = load(file).text
      if (!/\bmachine\b/.test(text) || !names.some((name) => text.includes(name))) return []
      return read(compiler, compiler.parse(file, text)).flatMap((found) => {
        const score = agree(found, graph)
        const line = lineOf(found.source, found.call.getStart(found.source))
        return score ? [{ file, found, score, id: `${relative(root, file)}:${line}` }] : []
      })
    })
    const best = Math.max(...list.map(({ score }) => score))
    return list.filter(({ score }) => score === best)
  }

  /** What was wrong before any edit, until a file changes. */
  let prior:
    | { readonly text: string; readonly file: string; readonly list: Complaint[] }
    | undefined
  /** The faults that an edit adds to those the project already has. */
  function faults(
    file: string,
    { before, after, found }: { before: string; after: string; found: Found },
  ): Fault[] {
    const known = new Map<string, number>()
    // The types quoted in a message change with the machine. The words of the library do not.
    const keyOf = ({ file, message }: Complaint) =>
      JSON.stringify([file, problemOf(message) ?? message])
    if (prior?.file !== file || prior.text !== before)
      prior = { file, text: before, list: compiler.check(file, before) }
    for (const item of prior.list) known.set(keyOf(item), (known.get(keyOf(item)) ?? 0) + 1)
    return compiler.check(file, after).flatMap((item) => {
      const left = known.get(keyOf(item)) ?? 0
      if (left) {
        known.set(keyOf(item), left - 1)
        return []
      }
      const text = item.file === file ? after : load(item.file).text
      const problem = problemOf(item.message)
      const place = item.file === file ? locate(found, item.start) : {}
      // The library writes the place of a mistake as state.event, wherever the sentence needs it.
      const named = problem
        ?.split(" ")
        .find((word) => word.startsWith(place.state + "."))
        ?.replace(/\.$/, "")
      return {
        message: problem ?? item.message.split("\n")[0]!,
        detail: item.message,
        file: relative(root, item.file),
        line: lineOf({ text }, item.start),
        ...place,
        ...(named && { event: place.event ?? named.slice(place.state!.length + 1) }),
      }
    })
  }

  return function respond({ write, ...review }: Request): Response {
    const { graph, pick, edits } = review
    const matches = candidates(graph, refresh()).filter(
      ({ id }) => pick === undefined || id === pick,
    )
    if (!matches.length)
      return {
        status: "missing",
        why: `No file in ${root} declares this machine. If you changed the file, reload the app. The editor cannot read a machine that code assembles.`,
      }
    if (matches.length > 1)
      return {
        status: "several",
        choices: matches.map(({ id, found }) => ({ id, name: found.name })),
      }
    const [{ file, found: first, id }] = matches as [Candidate]
    const path = relative(root, file)
    if (!isUtf8(readFileSync(file)))
      throw new Error(
        `${path} is not UTF-8 text, and saving it would damage it. Convert the file first.`,
      )
    const { text: before, mark } = load(file)
    const index = read(compiler, first.source).findIndex(({ call }) => call.pos === first.call.pos)
    let state = { text: before, found: first, graph }
    let refused: Draft["refused"]
    for (const [at, edit] of edits.entries())
      try {
        // Edits never add or remove a machine, so its place among the calls identifies it.
        const parse = (text: string) => read(compiler, compiler.parse(file, text))[index]
        state = change({ ...state, edit, parse })
      } catch (cause) {
        if (!(cause instanceof Refusal)) throw cause
        refused = { index: at, why: cause.message }
        break
      }
    const { text, found } = state
    const version = createHash("sha256").update(before).update("\0").update(text).digest("hex")
    const written = write !== undefined && write === version && !refused && text !== before
    const draft: Draft = {
      status: "open",
      id,
      name: found.name,
      file: path,
      link: editor.replace("{file}", encodeURI(file)),
      version,
      written,
      graph: state.graph,
      source: sourceOf(found, state.graph),
      faults: text === before ? [] : faults(file, { before, after: text, found }),
      diff: diff(before, text),
      ...(refused && { refused }),
    }
    if (written) {
      const real = own(file)
      if (real === undefined) throw new Error(`${path} leads out of the project.`)
      // The type check takes a while. Someone who saved meanwhile sees the edits on their version.
      if (load(real).text !== before) return respond(review)
      replace(real, mark + text)
    }
    return draft
  }
}

/** The types of the library say in plain words what is wrong with a machine, and where. */
const problemOf = (message: string) =>
  /Problem<"((?:\\.|[^"\\])*)">/.exec(message)?.[1]?.replace(/\\(.)/g, "$1")

/** The text of a file. TypeScript leaves a byte order mark out of its positions. */
function load(file: string) {
  const raw = readFileSync(file, "utf8")
  return raw.startsWith("\ufeff") ? { mark: "\ufeff", text: raw.slice(1) } : { mark: "", text: raw }
}

/** Write a file whole or not at all, so that a full disk cannot cut it short. */
function replace(file: string, text: string) {
  // Renaming over a file needs no right to write it.
  accessSync(file, constants.W_OK)
  const fresh = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`)
  try {
    writeFileSync(fresh, text)
    chmodSync(fresh, statSync(file).mode)
    renameSync(fresh, file)
  } catch (cause) {
    rmSync(fresh, { force: true })
    throw cause
  }
}
