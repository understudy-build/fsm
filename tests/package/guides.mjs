import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

// Check the installed copy of every guide in the checkout, including nested reference pages.
export function guides(root) {
  const files = [
    "README.md",
    ...readdirSync("docs", { recursive: true })
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => join("docs", name)),
  ]
  const pages = new Map(files.map((file) => [file, readFileSync(join(root, file), "utf8")]))
  const prose = new Map()
  const headings = new Map()
  for (const [file, markdown] of pages) {
    const text = markdown.replace(/^```.*?^```/gms, "")
    prose.set(file, text)
    // The guides use plain ATX headings and GitHub's lowercase, hyphenated fragments.
    headings.set(
      file,
      new Set(
        [...text.matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
          title
            .toLowerCase()
            .replace(/[^\w -]/g, "")
            .replaceAll(" ", "-"),
        ),
      ),
    )
  }
  for (const [file, text] of prose) {
    for (const [, href] of text.matchAll(/(?:\]\(|\bsrc(?:set)?=")([^\s")]+)/g)) {
      if (/^[a-z]+:/.test(href)) continue
      const [path, fragment] = href.split("#")
      const target = path ? join(dirname(file), path) : file
      if (!existsSync(join(root, target)) || (fragment && !headings.get(target)?.has(fragment))) {
        throw Error(file + " has a broken package link: " + href)
      }
    }
  }
  return pages
}
