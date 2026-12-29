<script lang="ts">
  import { untrack } from "svelte"

  import { useMachine } from "../../src/svelte.js"
  import { room, type RoomProps } from "./room.js"

  let { options, onview }: RoomProps = $props()
  const view = useMachine(
    room,
    untrack(() => options),
  )
  $effect(() => onview(view.current))
</script>

<output>{view.current.state}</output>
