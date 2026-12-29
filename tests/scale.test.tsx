// @vitest-environment happy-dom
import { insert, render as renderSolid } from "@solidjs/web"
import { cleanup, render } from "@testing-library/react"
import { mount as mountSvelte, unmount } from "svelte"
import { afterEach, expect, it, vi } from "vitest"
import { createApp, defineComponent, h, type PropType, version } from "vue"

import * as f from "../src/index.js"
import * as react from "../src/react.js"
import * as solid from "../src/solid.js"
import * as vue from "../src/vue.js"
import { row, type RowProps, type RowsProps } from "./rows.js"
import Rows from "./Rows.svelte"

afterEach(cleanup)

function Pick({ app, show }: RowProps) {
  const view = react.useActor(app)
  return <button onClick={() => view.send.pick()}>{show("row", view.data.picks)}</button>
}
function Total({ app, show }: RowProps) {
  return (
    <output>
      {show(
        "total",
        react.useActor(app, ({ data }) => data.total),
      )}
    </output>
  )
}

const rowProps = {
  app: { type: Object as PropType<RowProps["app"]>, required: true as const },
  show: { type: Function as PropType<RowProps["show"]>, required: true as const },
}
const VueTotal = defineComponent({
  props: rowProps,
  setup({ app, show }) {
    const total = vue.useActor(app, ({ data }) => data.total)
    return () => h("output", show("total", total.value))
  },
})
const VueRow = defineComponent({
  props: rowProps,
  setup({ app, show }) {
    const view = vue.useActor(app)
    return () =>
      h("li", [
        h("button", { onClick: () => view.value.send.pick() }, show("row", view.value.data.picks)),
        h(VueTotal, { app, show }),
      ])
  },
})

const frameworks: Record<string, (props: RowsProps, root: Element) => () => unknown> = {
  React({ apps, show }, container) {
    const rows = apps.map((app, index) => (
      <li key={index}>
        <Pick app={app} show={show} />
        <Total app={app} show={show} />
      </li>
    ))
    return render(<ul>{rows}</ul>, { container }).unmount
  },
  Vue({ apps, show }, root) {
    const app = createApp({ render: () => apps.map((item) => h(VueRow, { app: item, show })) })
    app.mount(root)
    return () => app.unmount()
  },
  Solid: ({ apps, show }, root) =>
    renderSolid(
      () =>
        apps.map((app) => {
          const view = solid.useActor(app)
          const total = solid.useActor(app, ({ data }) => data.total)
          const button = document.createElement("button")
          button.addEventListener("click", () => view().send.pick())
          insert(button, () => show("row", view().data.picks))
          const output = document.createElement("output")
          insert(output, () => show("total", total()))
          return [button, output]
        }),
      root,
    ),
  Svelte(props, target) {
    const page = mountSvelte(Rows, { target, props })
    return () => unmount(page)
  },
}

it.each(Object.entries(frameworks))(
  "%s renders only what changed among 1,000 actors on one screen",
  async (framework, mount) => {
    const apps = Array.from({ length: 1_000 }, () => f.actor(row))
    const rendered: string[] = []
    const show: RowProps["show"] = (part, value) => {
      rendered.push(part)
      return `${part} ${value}`
    }
    const root = document.createElement("div")
    document.body.append(root)
    const close = mount({ apps, show }, root)
    const buttons = [...root.querySelectorAll("button")]
    await vi.waitFor(() => expect(buttons).toHaveLength(1_000))

    rendered.length = 0
    buttons[500]!.click()
    await vi.waitFor(() => expect(buttons[500]!.textContent).toBe("row 1"))
    // Vue renders again after an unchanged computed value until 3.4.
    const extra = framework === "Vue" && version.startsWith("3.3") ? ["total"] : []
    expect(rendered).toEqual(["row", ...extra])

    rendered.length = 0
    for (const app of apps) app.view.send.add()
    await vi.waitFor(() => expect(root.textContent).not.toContain("total 0"))
    expect(rendered.filter((part) => part === "total")).toHaveLength(1_000)

    await close()
    root.remove()
    for (const app of apps) app.stop()
  },
)
