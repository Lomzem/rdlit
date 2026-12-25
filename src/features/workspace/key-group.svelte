<script lang="ts">
  import type { MARKS } from "#features/map";
  import { keyNames, type Shortcut } from "./keys.ts";

  interface Props {
    name: string;
    rows: readonly (Pick<Shortcut, "label" | "keys"> | (typeof MARKS)[number])[];
    isCurrent: boolean;
  }

  let { name, rows, isCurrent }: Props = $props();
</script>

<section class={{ current: isCurrent }}>
  <h2>{name}</h2>
  <ul>
    {#each rows as row, index (index)}
      <li data-mark={"shows" in row ? "" : undefined}>
        <span>{row.label}</span>
        <span class="keys">
          {#if "keys" in row}
            {#each keyNames(row) as key, place (place)}
              <kbd class={{ arrow: /^[←↑→↓]$/u.test(key) }}>{key}</kbd>
            {/each}
          {:else if "access" in row.shows}
            <i data-access={row.shows.access}></i>
          {:else}
            <b class={{ bad: row.shows.isBad }}>{row.shows.sign}</b>
          {/if}
        </span>
      </li>
    {/each}
  </ul>
</section>

<style>
  section {
    margin-bottom: 40px;
  }
  .current {
    color: var(--fg);
  }
  h2 {
    margin-bottom: 7px;
    font-size: 17px;
    font-weight: 600;
  }
  li {
    display: flex;
    gap: 14px;
    align-items: center;
    justify-content: space-between;
    min-height: 35px;
    font-size: 15px;
    line-height: 20px;
  }
  .keys {
    display: flex;
    flex: none;
    gap: 14px;
    font-size: 14px;
  }
  .current .keys {
    color: var(--focus);
  }
  kbd {
    font: inherit;
  }
  .arrow + .arrow {
    margin-left: -9px;
  }
  b {
    font-weight: 400;
  }
  .bad {
    color: var(--bad);
  }
  i {
    width: 52px;
    height: 24px;
    margin-right: 2px;
  }
  @media (720px <= width < 1100px) {
    section {
      margin-bottom: 48px;
    }
  }
</style>
