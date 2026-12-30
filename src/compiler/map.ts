import { encode, type SourceMapLine } from "@jridgewell/sourcemap-codec"

export function positions(source: string) {
  const starts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1)
  return (offset: number) => {
    let low = 0,
      high = starts.length
    while (low + 1 < high) {
      const mid = (low + high) >>> 1
      if (starts[mid]! <= offset) low = mid
      else high = mid
    }
    return { line: low + 1, column: offset - starts[low]! + 1 }
  }
}

// An enclosing rewrite can move an already rewritten expression (e.g. into
// a branch callback). Carry the original offsets through nested prints,
// then strip the markers in a single pass before handing the TSX to Vite.
export function mapping(source: string, file: string) {
  const locate = positions(source)
  let prefix = "\0"
  while (source.includes(prefix)) prefix += "\0"
  const pattern = new RegExp(prefix + "(\\d+)([+=])", "g")
  function mark(offset: number, original: boolean) {
    return prefix + offset + (original ? "+" : "=")
  }
  function finish(marked: string) {
    const lines: SourceMapLine[] = [[]]
    let column = 0
    let original = 0
    let copy = true
    let code = ""
    let start = 0
    function append(text: string) {
      if (!text) return
      code += text
      let i = 0
      while (i < text.length) {
        const { line, column: offset } = locate(original)
        const segments = lines[lines.length - 1]!
        segments.push([column, 0, line - 1, offset - 1])
        const next = text.indexOf("\n", i)
        const end = next === -1 ? text.length : next + 1
        if (copy) original += end - i
        column += end - i
        if (next >= 0) {
          lines.push([])
          column = 0
        }
        i = end
      }
    }
    for (const match of marked.matchAll(pattern)) {
      append(marked.slice(start, match.index))
      original = Number(match[1])
      copy = match[2] === "+"
      start = match.index + match[0].length
    }
    append(marked.slice(start))
    const map = {
      version: 3 as const,
      sources: [file],
      sourcesContent: [source],
      names: [] as string[],
      mappings: encode(lines),
    }
    return { code, map }
  }
  return { mark, finish }
}
