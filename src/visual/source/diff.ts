/** The changed lines with two lines around them, as `diff -u` writes them. */
export function diff(before: string, after: string): string {
  if (before === after) return ""
  const [a, b] = [before.split("\n"), after.split("\n")]
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  let tail = 0
  while (tail < Math.min(a.length, b.length) - start && a.at(-1 - tail) === b.at(-1 - tail)) tail++
  const [old, now] = [a.slice(start, a.length - tail), b.slice(start, b.length - tail)]
  // The longest common lines between the first change and the last.
  const best = Array.from({ length: old.length + 1 }, () => new Uint32Array(now.length + 1))
  for (let i = old.length - 1; i >= 0; i--)
    for (let j = now.length - 1; j >= 0; j--)
      best[i]![j] =
        old[i] === now[j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!)
  const lines = a.slice(Math.max(0, start - 2), start).map((line) => " " + line)
  let [i, j] = [0, 0]
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) {
      lines.push(" " + old[i])
      i++
      j++
    } else if (j >= now.length || (i < old.length && best[i + 1]![j]! >= best[i]![j + 1]!))
      lines.push("-" + old[i++])
    else lines.push("+" + now[j++])
  }
  lines.push(...a.slice(a.length - tail, a.length - tail + 2).map((line) => " " + line))
  return fold(lines).join("\n")
}

/** Leave out what is far from any change. */
function fold(lines: readonly string[]): string[] {
  const near = lines.map((_, i) =>
    lines.slice(Math.max(0, i - 2), i + 3).some((line) => line[0] !== " "),
  )
  return lines.flatMap((line, i) => (near[i] ? [line] : near[i - 1] ? ["…"] : []))
}
