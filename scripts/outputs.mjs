// Documentation shows what a program prints in a comment beside or below each console.log.
// `mark` numbers those calls, so that `differences` can compare each comment with the real output.
const call = /\bconsole\.log\(/g

export function mark(source) {
  let count = 0
  return source.replace(call, () => `console.log("§${count++}", `)
}

/** The comment that states what each console.log prints, or undefined where there is none. */
function stated(source) {
  return [...source.matchAll(call)].map(({ index }) => {
    let depth = 0
    let end = index + "console.log".length
    do {
      if (source[end] === "(") depth++
      if (source[end] === ")") depth--
      end++
    } while (depth)
    const [first, ...below] = source.slice(end).split("\n")
    const beside = /^[^/]*\/\/ ?(.*)$/.exec(first)?.[1]
    if (beside !== undefined) return beside
    const lines = below.slice(
      0,
      below.findIndex((line) => !/^\s*\/\//.test(line)),
    )
    return lines.length ? lines.map((line) => line.replace(/^\s*\/\/ ?/, "")).join("\n") : undefined
  })
}

// Node prints single quotes and wraps long objects. Durations and paths differ on every run.
const plain = (text) =>
  text
    .replaceAll("'", '"')
    .replace(/\bjust now\b/g, "0 ms ago")
    .replace(/\bjust (before|earlier)\b/g, "0 ms $1")
    .replace(/\b\d+ ms\b/g, "0 ms")
    .replace(/(created at) \S+/gi, "$1")
    .replace(/\s+/g, " ")
    .replace(/\[ | \]/g, (bracket) => bracket.trim())
    .trim()
/** A comment can explain a value after a comma or in parentheses. */
const says = (comment, output) =>
  comment === output || comment.startsWith(output + ", ") || comment.startsWith(output + " (")

/** What the comments of a snippet, or the text block below it, state and the program did not print. */
export function differences(source, { printed, below }) {
  const outputs = []
  for (const [, index, text] of printed.matchAll(/^§(\d+) ?([\s\S]*?)(?=^§\d+|$(?![\s\S]))/gm))
    (outputs[index] ??= []).push(plain(text))
  const all = stated(source)
  if (below !== undefined && all.length) all[all.length - 1] ??= below
  return all.flatMap((comment, index) => {
    if (comment === undefined) return []
    const real = outputs[index] ?? ["nothing"]
    return real.some((output) => says(plain(comment), output))
      ? []
      : [`states ${plain(comment)}\nprints ${real.join("\n       ")}`]
  })
}
