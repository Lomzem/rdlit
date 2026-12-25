<script lang="ts">
  import { addressParts, type Sheet } from "#features/compile";
  import { markAddress, markText } from "./find.ts";
  import type { MapState } from "./map.svelte.ts";
  import Marked from "./marked.svelte";
  import type { Rows } from "./rows.ts";

  interface Props {
    map: MapState;
    sheet: Sheet;
    rows: Rows;
    row: number;
  }

  let { map, sheet, rows, row }: Props = $props();

  const node = $derived(rows.node(row));
  const { arranging, canEdit, source } = $derived(map.host);
  const isTarget = $derived(
    arranging.prompt?.kind === "drag" &&
      !arranging.isBadTarget &&
      arranging.prompt.to === sheet.folder(node),
  );
  /** Only if the register above has another one. */
  const prefix = $derived.by(() => {
    const isAfterRegister = row > 0 && !rows.elements(row - 1);
    if (isAfterRegister && sheet.page(rows.node(row - 1)) === sheet.page(node)) return undefined;
    return markAddress(addressParts(sheet.address(node)), map.parsed)[0];
  });
</script>

<h2 class={["folder", { target: isTarget }]} draggable={canEdit && source === "closed"}>
  <span class="path"><Marked parts={markText(sheet.folder(node), map.parsed)} /></span>
  {#if prefix}
    <span class="prefix"><Marked parts={prefix} /></span>
  {/if}
</h2>

<style>
  .folder {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: var(--name);
    height: 43px;
    padding-right: var(--name-gap);
    font-size: 17px;
    font-weight: 600;
  }
  .target {
    width: calc(var(--name) + 8px);
    margin-left: -8px;
    padding-left: 8px;
    outline: 2px dashed var(--focus);
    outline-offset: -2px;
  }
  .path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .prefix {
    color: var(--quiet);
    font: 13px var(--font-number);
  }
  @media (width < 720px) {
    .folder {
      height: 36px;
    }
  }
</style>
