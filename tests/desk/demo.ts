/// <reference types="vite/client" />
import { start } from "./main.js"

import css from "./style.css?inline"

const style = document.createElement("style")
style.textContent = css
document.head.append(style)
const desk = start(document.body.appendChild(document.createElement("main")))
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) desk.stop()
})
