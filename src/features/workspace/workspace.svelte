<script lang="ts">
  import OpenFile from "./open-file.svelte";
  import Start from "./start.svelte";
  import { Workbench } from "./workbench.svelte.ts";

  const workbench = new Workbench();

  let isDragging = $state(false);

  function drag(event: DragEvent) {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    isDragging = true;
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    isDragging = false;
    if (event.dataTransfer) workbench.drop(event.dataTransfer.items);
  }
</script>

<svelte:window
  ondragover={drag}
  ondragleave={(event) => (isDragging = event.relatedTarget !== null)}
  ondrop={drop}
/>
<svelte:head>
  <title>{workbench.session?.view.name ?? "rdlit"}</title>
</svelte:head>

<div class="contents" {@attach workbench.followSystem} {@attach workbench.restore}>
  {#if workbench.session}
    {#key workbench.session}
      <OpenFile {workbench} session={workbench.session} />
    {/key}
  {:else}
    <Start {workbench} {isDragging} />
  {/if}
</div>
