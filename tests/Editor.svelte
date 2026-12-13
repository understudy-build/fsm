<script lang="ts">
  import { untrack } from "svelte"
  import { drafts } from "../examples/auto-save.js"
  import { useActor, useMachine } from "../src/svelte.js"
  import type { EditorProps } from "./editor.js"

  let props: EditorProps = $props()
  const editor = untrack(() =>
    "session" in props ? useActor(props.session) : useMachine(drafts, props.options),
  )
  function edit() {
    const { state, actions } = editor.current
    actions.edit({ draft: state._tag === "idle" ? "A" : "B" })
  }
</script>

<button onclick={edit}>{editor.current.state._tag}</button>
