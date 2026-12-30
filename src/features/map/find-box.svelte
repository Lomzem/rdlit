<script lang="ts">
  import { fieldToOpen } from "./find.ts";
  import type { MapState } from "./map.svelte.ts";

  interface Props {
    map: MapState;
    input?: HTMLInputElement;
    onenter: () => void;
    onsearch: () => void;
    onleave: () => void;
  }

  let { map, input = $bindable(), onenter, onsearch, onleave }: Props = $props();

  const { arranging } = $derived(map.host);
  /** While the user moves registers, the box finds folders. */
  const folder = $derived(arranging.prompt?.kind === "folder" ? arranging.prompt : undefined);

  function search(value: string) {
    if (folder) {
      arranging.answer({ query: value });
      return;
    }
    onsearch();
    void map.search(value);
  }

  function folderKeydown(event: KeyboardEvent) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (arranging.destination !== undefined) arranging.moveTo(arranging.destination);
  }

  function openTarget() {
    map.flushSearch();
    const { sheet } = map.host;
    if (!sheet || map.target < 0) return;
    void map.open(map.target, fieldToOpen(sheet, map.target, map.parsed));
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (folder) {
      folderKeydown(event);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      map.flushSearch();
      if (map.searching) void map.step(event.key === "ArrowDown" ? "next" : "previous");
    } else if (event.key === "Enter") openTarget();
    else if (event.key === "Escape") onleave();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<div class={["find", { filled: (folder?.query ?? map.query) !== "", moving: folder }]}>
  <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <path d="m12 12 5 5" />
  </svg>
  <input
    bind:this={input}
    aria-label={folder ? "Group name" : "Find"}
    aria-controls="registers"
    placeholder={folder ? "Group name" : "Find"}
    autocomplete="off"
    spellcheck="false"
    value={folder?.query ?? map.query}
    oninput={(event) => search(event.currentTarget.value)}
    onfocus={onenter}
    onkeydown={keydown}
  />
  <kbd aria-hidden="true">/</kbd>
  <button
    aria-label="Clear search"
    onclick={() => {
      if (folder) search("");
      else void map.search("");
      input?.focus();
    }}
  >
    ×
  </button>
</div>

<style>
  .find {
    display: flex;
    gap: 9px;
    align-items: center;
    width: max-content;
    max-width: 100%;
    height: 40px;
    color: var(--quiet);
  }
  svg {
    flex: none;
    fill: none;
    stroke: currentcolor;
    stroke-width: 1.7;
  }
  input {
    width: 35px;
    min-width: 0;
    height: 100%;
    color: var(--fg);
    outline: none;
  }
  input::placeholder {
    color: var(--quiet);
    opacity: 1;
  }
  kbd {
    font: 13px var(--font-source);
  }
  button {
    display: none;
    width: 32px;
    height: 36px;
    color: var(--focus);
    font-size: 20px;
    text-align: center;
  }
  .find:is(:focus-within, .filled, .moving) {
    width: min(350px, 100%);
  }
  .find:is(:focus-within, .filled, .moving) input {
    flex: 1;
  }
  .find:focus-within {
    box-shadow: inset 0 -2px var(--focus);
  }
  .find:is(:focus-within, .filled, .moving) kbd {
    display: none;
  }
  .filled button {
    display: block;
  }
  @media (width < 960px) {
    kbd {
      display: none;
    }
  }
  @media (width < 720px) {
    .find {
      width: 100%;
      height: 44px;
    }
    :global(header:has(+ main .count .group)) .find {
      width: calc(100% - 190px);
    }

    input {
      font-size: 16px;
    }
    .find:not(:focus-within, .filled, .moving) kbd {
      display: block;
    }
  }
</style>
