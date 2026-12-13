<script lang="ts">
  import { untrack } from "svelte"
  import { drafts } from "../examples/auto-save.js"
  import { editor as screen } from "../examples/editor.js"
  import { useActor, useMachine } from "../src/svelte.js"
  import type { EditorProps } from "./editor.js"

  let props: EditorProps = $props()
  const editor = untrack(() => {
    if ("session" in props) return useActor(props.session)
    if ("nested" in props) return useMachine(screen, props.nested)
    return useMachine(drafts, props.options)
  })
  const draft = $derived(
    "children" in editor.current ? editor.current.children.draft : editor.current,
  )

  function edit() {
    if (!draft) return
    const { state, actions } = draft
    actions.edit({ draft: state._tag === "idle" ? "A" : "B" })
  }
</script>

{#if draft}
  <button onclick={edit}>{draft.state._tag}</button>
{/if}
