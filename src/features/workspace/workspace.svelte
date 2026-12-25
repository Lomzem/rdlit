<script lang="ts">
  import OpenFile from "./open-file.svelte";
  import Start from "./start.svelte";
  import { Workbench } from "./workbench.svelte.ts";

  const workbench = new Workbench();

  let picker = $state<HTMLInputElement>();

  function pick() {
    picker?.click();
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    workbench.read(event.dataTransfer?.files[0]);
  }
</script>

<svelte:window
  ondragover={(event) => event.dataTransfer?.types.includes("Files") && event.preventDefault()}
  ondrop={drop}
  onbeforeunload={(event) => workbench.session?.view.edited && event.preventDefault()}
/>
<svelte:head>
  <title>{workbench.session?.view.name ?? "rdlit"}</title>
</svelte:head>

<div class="contents" {@attach workbench.followSystem}>
  {#if workbench.session}
    {#key workbench.session}
      <OpenFile {workbench} session={workbench.session} onpick={pick} />
    {/key}
  {:else}
    <Start {workbench} onpick={pick} />
  {/if}
</div>
<input
  bind:this={picker}
  type="file"
  accept=".rdl"
  aria-label="File"
  hidden
  onchange={(event) => {
    workbench.read(event.currentTarget.files?.[0]);
    event.currentTarget.value = "";
  }}
/>
