<script lang="ts">
  import { tick } from "svelte";
  import type { Changes } from "./changes.svelte.ts";
  import FileButton from "./file-button.svelte";
  import type { Many } from "./offers.svelte.ts";
  import VersionRow from "./version-row.svelte";

  let { changes }: { changes: Changes } = $props();

  const { choice } = $derived(changes);
  const { offers } = $derived(choice);

  function focusFirst(viewport: HTMLElement) {
    void tick().then(() => viewport.querySelector("button")?.focus({ preventScroll: true }));
  }

  function keydown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-version]")];
    const at = buttons.findIndex((button) => button === document.activeElement);
    const places: Readonly<Record<string, number>> = {
      ArrowDown: Math.min(at + 1, buttons.length - 1),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: buttons.length - 1,
    };
    const to = buttons[places[event.key] ?? -1];
    if (!to) return;
    event.preventDefault();
    to.focus();
  }
</script>

{#snippet names(kind: Many)}
  {#each offers.names as named (named.name)}
    <button class="named" data-version onclick={() => changes.chooseNamed(kind, named)}>
      <span class="label">{named.name}</span>
      <span class="detail">{named.detail}</span>
    </button>
  {/each}
  {#if offers.hasMore}
    <button class="named" data-version onclick={() => choice.showMore()}>
      <span class="label">More…</span>
    </button>
  {/if}
{/snippet}

<div
  class="viewport"
  role="toolbar"
  aria-orientation="vertical"
  tabindex="-1"
  aria-label="Compare with"
  onkeydown={keydown}
  {@attach focusFirst}
>
  {#each changes.versions as version (version.kind)}
    <VersionRow {changes} {version} />
    {#if version.toggle && version.kind === offers.openKind}{@render names(offers.openKind)}{/if}
  {/each}
  <div class="row">
    <FileButton {changes}><span class="label">Another file…</span></FileButton>
  </div>
  <button class="row" data-version onclick={() => changes.open("paste")}>
    <span class="label">Paste…</span>
  </button>
  {#if choice.current}
    <button class="row" data-version onclick={() => changes.open("older")}>
      <span class="label">View source <span class="detail">{choice.current.name}</span></span>
    </button>
  {/if}
</div>

<style>
  .viewport {
    min-height: 0;
    overflow: hidden auto;
    scrollbar-width: none;
  }
  .viewport :global([data-version]) {
    width: 100%;
  }
  .row,
  .row :global(button) {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    min-height: 54px;
  }
  .named {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    min-height: 36px;
    contain-intrinsic-height: 36px;
    content-visibility: auto;
  }
  .viewport :global([data-version]:focus-visible),
  .viewport :global([data-version]:hover) {
    outline: none;
    background: var(--hover);
  }
  .viewport :global([data-version]:focus-visible) {
    box-shadow: inset 0 -1px var(--focus);
  }
  .label {
    display: flex;
    justify-content: space-between;
    min-width: 0;
    padding: 0 24px 0 8px;
  }
  .detail {
    overflow: hidden;
    color: var(--quiet);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .named .label {
    padding-left: 31px;
    overflow: hidden;
    font-size: 15px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (width < 720px) {
    .row,
    .row :global(button) {
      grid-template-columns: minmax(0, 1fr);
    }
    .named {
      grid-template-columns: auto minmax(0, 1fr);
      min-height: 44px;
    }
    .label {
      padding: 0 8px;
    }
  }
</style>
