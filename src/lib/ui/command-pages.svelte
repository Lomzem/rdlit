<script lang="ts">
  import { isTypeaheadKey } from "@ui-sdk/core";
  import type { Snippet } from "svelte";
  import { PAGE_SIZE, matchesFor, type Command, type CommandGroup } from "./commands.ts";

  interface Props {
    initialQuery: string;
    commands: readonly Command[];
    extra?: CommandGroup;
    items: Snippet<[readonly Command[]]>;
  }
  let { commands, extra, items, initialQuery }: Props = $props();
  let filter = $state<HTMLInputElement>();
  let alternate = $state(false);
  let query = $derived(initialQuery);
  let requested = $state(0);
  const all = $derived(alternate && extra ? extra.commands : commands);
  const matches = $derived(matchesFor(all, query));
  const last = $derived(Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1) * PAGE_SIZE);
  const start = $derived(Math.min(requested, last));
  const end = $derived(Math.min(start + PAGE_SIZE, matches.length));

  function move(at: number) {
    requested = Math.max(0, at);
    filter?.closest("[role=menu]")?.scrollTo(0, 0);
  }

  function page(at: number) {
    // The next page can disable its button or remove the focused row.
    if (at <= 0 || at >= last || !(document.activeElement instanceof HTMLButtonElement))
      filter?.focus();
    move(at);
  }

  function switchGroup() {
    alternate = !alternate;
    query = "";
    move(0);
  }

  function keydown(event: KeyboardEvent) {
    const menu = filter?.closest<HTMLElement>("[role=menu]");
    if (!menu || !filter || !(event.target instanceof HTMLElement) || !menu.contains(event.target))
      return;
    const { key, target } = event;
    const first = menu.querySelector<HTMLElement>("[role=menuitem]");
    if (key === "Tab") {
      const stops = Array.from(menu.querySelectorAll<HTMLElement>("input,button:enabled"));
      if (first) stops.push(first);
      if (event.shiftKey) stops.reverse();
      const active = target.matches("[role=menuitem]") ? first : target;
      const index = active ? stops.indexOf(active) : -1;
      stops[(index + 1) % stops.length]?.focus();
    } else if (key === "Escape") {
      if (!query) return;
      query = "";
      move(0);
      filter.focus();
    } else if (key === "PageDown" || key === "PageUp") {
      if (key === "PageUp" || end < matches.length)
        page(start + (key === "PageUp" ? -PAGE_SIZE : PAGE_SIZE));
    } else if (target === filter) {
      if (key === "ArrowDown") first?.focus();
      else if (key === "Enter") {
        if (query.trim()) first?.click();
      } else {
        event.stopPropagation();
        return;
      }
    } else if (target instanceof HTMLButtonElement && (key === "Enter" || key === " ")) {
      event.stopPropagation();
      return;
    } else if (isTypeaheadKey(event) && key !== " ") {
      filter.focus();
      if (key !== "/") query += key;
      move(0);
    } else return;
    event.stopPropagation();
    event.preventDefault();
  }
</script>

<svelte:window onkeydowncapture={keydown} />

<div class={["tools", { filtered: !!query.trim() }]}>
  <input
    type="search"
    bind:this={filter}
    bind:value={query}
    oninput={() => move(0)}
    placeholder="Filter"
    aria-label="Filter"
    autocomplete="off"
    spellcheck="false"
  />
  {#if extra?.commands.length}
    <button class="group" aria-pressed={alternate} onclick={switchGroup}>{extra.label}</button>
  {/if}
  <div class="pages">
    <button
      aria-label="Previous page"
      disabled={start === 0}
      onclick={() => page(start - PAGE_SIZE)}
    >
      ‹
    </button>
    <span aria-live="polite">
      {matches.length ? `${start + 1}–${end} / ${matches.length}` : "0"}
    </span>
    <button aria-label="Next page" disabled={end === matches.length} onclick={() => page(end)}>
      ›
    </button>
  </div>
</div>
{@render items(matches.slice(start, end))}

<style>
  .tools.filtered:has(input:focus) + :global([role="menuitem"]) {
    background: var(--track);
    color: var(--focus);
  }
  .tools {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 0 6px;
    position: sticky;
    top: calc(-1 * var(--menu-pad));
    z-index: 1;
    padding: 4px 8px 0;
    border-bottom: 1px solid var(--line);
    background: var(--pad);
  }
  input {
    width: 100%;
    height: 36px;
    padding: 0 8px;
    border: 1px solid var(--line);
  }
  button {
    text-align: center;
    min-width: 40px;
    height: 36px;
    color: var(--focus);
  }
  .group {
    padding-inline: 7px;
    font-size: 14px;
  }
  button:is(:hover, [aria-pressed="true"]):enabled {
    background: var(--track);
  }
  button:disabled {
    color: var(--quiet);
    opacity: 0.45;
  }
  input:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .pages {
    grid-column: 1/-1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--quiet);
    font: 13px var(--font-number);
  }
  .pages button {
    font-size: 20px;
  }
  @media (pointer: coarse), (width <= 600px) {
    input,
    button {
      min-width: 44px;
      height: 44px;
    }
  }
</style>
