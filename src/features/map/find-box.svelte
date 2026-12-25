<script lang="ts">
  import { fieldToOpen } from "./find.ts";
  import type { MapState } from "./map.svelte.ts";

  interface Props {
    map: MapState;
    input?: HTMLInputElement;
    onsearch: () => void;
    onleave: () => void;
  }

  let { map, input = $bindable(), onsearch, onleave }: Props = $props();

  function openTarget() {
    const { sheet } = map.host;
    if (!sheet || map.target < 0) return;
    void map.open(map.target, fieldToOpen(sheet, map.target, map.parsed));
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (map.searching) void map.step(event.key === "ArrowDown" ? "next" : "previous");
    } else if (event.key === "Enter") openTarget();
    else if (event.key === "Escape") onleave();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class={["find", { filled: map.query !== "" }]}>
  <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" />
    <path d="m12 12 5 5" />
  </svg>
  <input
    bind:this={input}
    aria-label="Find"
    aria-controls="registers"
    aria-activedescendant={map.target < 0 ? undefined : `register-${map.target}`}
    placeholder="Find"
    autocomplete="off"
    spellcheck="false"
    value={map.query}
    oninput={(event) => {
      const { value } = event.currentTarget;
      onsearch();
      void map.search(value);
    }}
    onkeydown={keydown}
  />
  <kbd aria-hidden="true">/</kbd>
  <button
    aria-label="Clear search"
    onclick={() => {
      void map.search("");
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
    width: 32px;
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
    font: inherit;
  }
  button {
    display: none;
    width: 32px;
    height: 36px;
    color: var(--focus);
    font-size: 20px;
    text-align: center;
  }
  .find:is(:focus-within, .filled) {
    width: min(350px, 100%);
  }
  .find:is(:focus-within, .filled) input {
    flex: 1;
  }
  .find:focus-within {
    box-shadow: inset 0 -2px var(--focus);
  }
  .find:is(:focus-within, .filled) kbd {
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
    input {
      font-size: 16px;
    }
    .find:not(:focus-within, .filled) kbd {
      display: block;
    }
  }
</style>
