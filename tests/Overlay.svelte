<script lang="ts">
  import { untrack } from "svelte"

  import { player } from "../examples/overlay.js"
  import { useActor, useMachine } from "../src/svelte.js"
  import type { OverlayProps } from "./overlay.js"

  let props: OverlayProps = $props()
  const view = untrack(() => ("app" in props ? useActor(props.app) : useMachine(player, props)))
  const regions = $derived(view.current.children)
  function toggle() {
    if (regions.playback.is("paused")) regions.playback.send.play()
    else view.current.send.pause()
  }
</script>

<button onclick={toggle}>{regions.playback.state} {regions.controls.state}</button>
