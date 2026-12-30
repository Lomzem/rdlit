<script lang="ts">
  import type { Sheet } from "#features/compile";
  import BranchRow from "./branch-row.svelte";
  import Folder from "./folder.svelte";
  import type { MapState } from "./map.svelte.ts";
  import RegisterRow from "./register-row.svelte";
  import type { Rows } from "./rows.ts";
  import RowTools from "./row-tools.svelte";

  interface Props {
    map: MapState;
    sheet: Sheet;
    rows: Rows;
    row: number;
  }

  let { map, sheet, rows, row }: Props = $props();

  const hasTools = $derived(map.canArrange);
</script>

{#if rows.hasFolder(row)}<Folder {map} {sheet} {rows} {row} />{/if}
{#if rows.elements(row)}
  <BranchRow {map} {sheet} {row} />
{:else if !rows.isCollapsed(row)}
  <RegisterRow {map} {sheet} {row} />
  {#if hasTools}<RowTools {map} {sheet} {row} />{/if}
{/if}
