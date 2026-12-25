<script lang="ts">
  import type { Thumbnail } from "./thumbnail.ts";

  interface Props extends Pick<Thumbnail, "bars"> {
    isLarge?: boolean;
  }

  let { bars, isLarge = false }: Props = $props();
</script>

<span class={["thumbnail", { large: isLarge }]} aria-hidden="true">
  {#each bars as { bits: label, blocks }, index (index)}
    <span class={{ wide: label !== undefined }}>
      {#if label}<span class="bits">{label}</span>{/if}
      <span class="track">
        {#each blocks as [column, bits, isRead] (column)}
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
    --bar: 5px;
    display: grid;
    gap: 2px;
    align-content: start;
  }
  .large {
    --bar: 26px;
  }
  .thumbnail:not(.large) .wide {
    --bar: 9px;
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
    background: var(--track);
  }
  .block {
    grid-row: 1;
    grid-column: var(--column) / span var(--bits);
    height: var(--bar);
    margin-right: 2px;
    background: var(--bit);
    box-shadow:
      2px 0 light-dark(transparent, var(--bg)),
      inset 0 0 0 1px light-dark(var(--block-edge, var(--bit-edge)), transparent);
  }
  .read {
    --block-edge: var(--read-edge);
    background: var(--read);
  }
  @media (width < 720px) {
    .thumbnail:not(.large) {
      --bar: 4px;
    }
  }
</style>
