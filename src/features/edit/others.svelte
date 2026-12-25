<script lang="ts">
  import { oneLine, textOf, type Part } from "#features/compile";

  interface Props {
    /** What else an edit changes. */
    parts: readonly Part[];
    measure: (text: string) => number;
    /** The pixels for the line, if the place around it does not give them. */
    room?: number;
  }

  let { parts, measure, room }: Props = $props();

  let width = $state(0);

  const all = $derived(textOf(parts));
  const full = $derived(Math.ceil(measure(all)) + 1);
  const line = $derived(oneLine(parts, room ?? width, measure));
</script>

<!-- A shortened line tells all of it at the pointer. -->
<span
  class={["others", { given: room !== undefined }]}
  style:--full="{full}px"
  title={line === all ? undefined : all}
  bind:clientWidth={width}
>
  {line}
</span>

<style>
  .others {
    flex: 0 1 var(--full);
    overflow: hidden;
    min-width: 0;
    color: var(--quiet);
    white-space: nowrap;
  }
  .given {
    flex: none;
  }
</style>
