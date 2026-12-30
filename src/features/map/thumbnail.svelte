<script lang="ts">
  import type { Thumbnail } from "./thumbnail.ts";

  interface Props extends Pick<Thumbnail, "bars"> {
    isLarge?: boolean;
  }

  let { bars, isLarge = false }: Props = $props();
</script>

<span class={["thumbnail", { large: isLarge }]} aria-hidden="true">
  {#each bars as { bits: label, blocks }, index (index)}
    <span class={{ wide: isLarge && label !== undefined }}>
      {#if isLarge && label}<span class="bits">{label}</span>{/if}
      <span class="track">
        {#each blocks as [column, bits, isRead], block (block)}
          <span
            class={["block", { read: isRead }]}
            style:--column={column}
            style:--bits={bits}
          ></span>
        {/each}
      </span>
    </span>
  {/each}
</span>

<style>
  .thumbnail {
    --bar: 4px;
    display: grid;
    gap: 2px;
    align-content: start;
  }
  .large {
    --bar: 26px;
  }
  .wide {
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr);
    align-items: center;
    margin-bottom: 4px;
  }
  .bits {
    color: var(--quiet);
    font: 12px / 12px var(--font-number);
  }
  .track {
    display: grid;
    grid-template-columns: repeat(32, minmax(0, 1fr));
    height: var(--bar);
    align-items: center;
  }
  .track::before {
    grid-row: 1;
    grid-column: 1 / -1;
    height: 1px;
    background: var(--line);
    content: "";
  }
  .block {
    grid-row: 1;
    grid-column: var(--column) / span var(--bits);
    height: var(--bar);
    margin-right: 1px;
    background: var(--bit-edge);
  }
  .read {
    background: var(--read-edge);
  }
  .large .block {
    margin-right: 2px;
    background: var(--bit);
  }
  .large .read {
    background: var(--read);
  }
</style>
