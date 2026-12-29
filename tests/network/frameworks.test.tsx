// @vitest-environment happy-dom
import { insert, render as renderSolid } from "@solidjs/web"
import { cleanup, render } from "@testing-library/react"
import { StrictMode } from "react"
import { createRenderEffect } from "solid-js"
import { mount as mountSvelte, unmount } from "svelte"
import { afterEach } from "vitest"
import { createApp, h } from "vue"

import * as react from "../../src/react.js"
import * as solid from "../../src/solid.js"
import * as vue from "../../src/vue.js"
import { catalog, checkCatalog, options, screen, type CatalogProps } from "./catalog.js"
import Catalog from "./Catalog.svelte"
import { network } from "./server.js"

network()
afterEach(cleanup)

function Form({ query, hits, status, alert, type, retry }: ReturnType<typeof screen>) {
  return (
    <>
      <input
        aria-label="Search"
        value={query}
        onChange={(event) => type(event.currentTarget.value)}
      />
      <output>{status}</output>
      <ul>
        {hits.map((hit) => (
          <li key={hit}>{hit}</li>
        ))}
      </ul>
      {alert && (
        <p role="alert">
          {alert} <button onClick={retry}>Retry</button>
        </p>
      )}
    </>
  )
}
function Owned({ clock }: Extract<CatalogProps, { clock: unknown }>) {
  return <Form {...screen(react.useMachine(catalog, options(clock)))} />
}
function Followed({ app }: Extract<CatalogProps, { app: unknown }>) {
  return <Form {...screen(react.useActor(app))} />
}

checkCatalog("React", (props) => {
  const page = render(
    <StrictMode>{"app" in props ? <Followed {...props} /> : <Owned {...props} />}</StrictMode>,
  )
  return { root: page.container, close: page.unmount }
})

checkCatalog("Vue", (props) => {
  const root = document.createElement("div")
  const app = createApp({
    setup() {
      const view =
        "app" in props ? vue.useActor(props.app) : vue.useMachine(catalog, options(props.clock))
      return () => {
        const { query, hits, status, alert, type, retry } = screen(view.value)
        return [
          h("input", {
            "aria-label": "Search",
            value: query,
            onInput: (event: Event) => type((event.target as HTMLInputElement).value),
          }),
          h("output", status),
          h(
            "ul",
            hits.map((hit) => h("li", { key: hit }, hit)),
          ),
          alert
            ? h("p", { role: "alert" }, [alert, h("button", { onClick: retry }, "Retry")])
            : null,
        ]
      }
    },
  })
  app.mount(root)
  return { root, close: () => app.unmount() }
})

function element<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: object = {}) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  return node
}

checkCatalog("Solid", (props) => {
  const root = document.createElement("div")
  const close = renderSolid(() => {
    const view =
      "app" in props ? solid.useActor(props.app) : solid.useMachine(catalog, options(props.clock))
    const page = () => screen(view())
    const input = element("input", { "aria-label": "Search" })
    input.addEventListener("input", () => page().type(input.value))
    createRenderEffect(
      () => page().query,
      (query) => void (input.value = query),
    )
    const status = element("output")
    insert(status, () => page().status)
    const list = element("ul")
    insert(list, () =>
      page().hits.map((hit) => {
        const item = element("li")
        item.textContent = hit
        return item
      }),
    )
    const problem = () => {
      const { alert, retry } = page()
      if (!alert) return null
      const paragraph = element("p", { role: "alert" })
      const button = element("button")
      button.textContent = "Retry"
      button.addEventListener("click", retry)
      paragraph.append(alert, button)
      return paragraph
    }
    return [input, status, list, problem]
  }, root)
  return { root, close }
})

checkCatalog("Svelte", (props) => {
  const root = document.createElement("div")
  const page = mountSvelte(Catalog, { target: root, props })
  return { root, close: () => unmount(page) }
})
