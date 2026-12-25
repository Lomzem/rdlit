<script lang="ts">
  import { MARKS } from "#features/map";
  import BottomStrip from "#lib/ui/bottom-strip.svelte";
  import { returnFocus } from "#lib/ui/return-focus.ts";
  import KeyGroup from "./key-group.svelte";
  import { GROUPS, keyNames, type Group, type Shortcut, type Shortcuts } from "./keys.ts";

  interface Props {
    shortcuts: Shortcuts;
    /** The group of the place that the user came from. */
    current: Group;
    width: number;
    onclose: () => void;
  }

  let { shortcuts, current, width, onclose }: Props = $props();

  const groups = $derived.by(() => {
    const all: readonly Shortcut[] = Object.values(shortcuts);
    const names = [current, ...GROUPS.filter((name) => name !== current)];
    const ofKeys = names.map((name) => ({ name, rows: all.filter(({ group }) => group === name) }));
    return [...ofKeys, { name: "Marks", rows: MARKS }];
  });

  /** Each group goes below the column that is the shortest so far. A title counts as two rows. */
  const columns = $derived.by(() => {
    const count = [1100, 720].filter((edge) => width >= edge).length + 1;
    const heights = Array.from({ length: count }, () => 0);
    const placed = groups.map((group) => {
      const column = heights.indexOf(Math.min(...heights));
      heights[column] = (heights[column] ?? 0) + group.rows.length + 2;
      return { ...group, column };
    });
    return heights.map((_, index) => placed.filter(({ column }) => column === index));
  });

  function focus(view: HTMLElement) {
    view.focus({ preventScroll: true });
  }
</script>

<div class="screen">
  <div class="axis" aria-hidden="true">Keys</div>
  <div
    class="view"
    role="region"
    aria-label="Keys"
    tabindex="-1"
    {@attach returnFocus}
    {@attach focus}
  >
    <div class="columns">
      {#each columns as column, index (index)}
        <div>
          {#each column as { name, rows }, place (place)}
            <KeyGroup {name} {rows} isCurrent={name === current} />
          {/each}
        </div>
      {/each}
    </div>
  </div>
  <BottomStrip>
    {#snippet actions()}
      <button onclick={onclose}>Close <kbd>{keyNames(shortcuts.close)[0]}</kbd></button>
    {/snippet}
  </BottomStrip>
</div>

<style>
  .screen {
    display: grid;
    position: absolute;
    inset: 0;
    z-index: 11;
    grid-template-rows: var(--ruler) minmax(0, 1fr);
    padding: 0 var(--edge) var(--strip) var(--inset);
    background: var(--bg);
  }
  .axis {
    align-self: center;
    padding-left: var(--gutter);
    color: var(--quiet);
    font-size: 14px;
  }
  .view {
    overflow: hidden auto;
    scrollbar-width: none;
  }
  .view:focus-visible {
    outline: none;
  }
  .columns {
    display: flex;
    gap: 6%;
    padding: 12px 22px 24px;
    color: var(--quiet);
  }
  .columns > div {
    flex: 1;
    min-width: 0;
  }
  kbd {
    margin-left: 10px;
    font: inherit;
  }
  @media (720px <= width < 1100px) {
    .columns {
      padding-bottom: 36px;
    }
  }
  @media (width < 720px) {
    .axis {
      padding-left: 0;
    }
    .columns {
      padding: 8px 0;
    }
  }
</style>
