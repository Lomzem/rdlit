<script lang="ts">
  import type { Editing } from "./editing.svelte.ts";
  import type { Box } from "./register.ts";

  interface Props {
    editing: Editing;
    box: Box;
    value: string;
    label: string;
    id?: string;
    tabindex?: number;
    disabled?: boolean;
    placeholder?: string;
    /** What shows without the focus if the value has no room. */
    short?: string;
  }

  let {
    editing,
    box,
    value,
    label,
    id,
    tabindex,
    disabled,
    placeholder,
    short = value,
  }: Props = $props();

  const text = $derived(editing.textIn(box));
  const isWrong = $derived(editing.isWrong(box));
  const { notation } = $derived(editing);
  /** A command for the draft can stand outside of its box. */
  function leave({ relatedTarget }: FocusEvent) {
    const isKept = relatedTarget instanceof Element && relatedTarget.closest("[data-keeps-draft]");
    if (!isKept) editing.leave(box);
  }
</script>

<span class={["box", { short: short !== value, draft: text !== undefined }]} data-short={short}>
  <input
    {id}
    {tabindex}
    {disabled}
    {placeholder}
    readonly={!editing.canEdit && box.key !== "word" && box.key !== "value"}
    aria-label={label}
    aria-invalid={isWrong ? "true" : undefined}
    autocomplete="off"
    spellcheck="false"
    data-key={box.key}
    title={short === value ? undefined : value}
    value={text ?? value}
    oninput={({ currentTarget }) =>
      editing.type(box, currentTarget.value, currentTarget.clientWidth)
    }
    onblur={leave}
  />
  {#if text !== undefined && notation?.isInside}
    <span class="note" aria-hidden="true">{notation.text}</span>
  {/if}
</span>

<style>
  .box {
    display: block;
    position: relative;
    min-width: 0;
    height: 100%;
  }
  .draft:not(:has(input:is([data-key="name"], [data-key="field"]))),
  .draft:focus-within {
    anchor-name: --draft;
  }
  input {
    width: 100%;
    height: 100%;
    padding: var(--box, 0 4px);
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: inherit;
  }
  input::placeholder {
    color: var(--quiet);
    opacity: 1;
  }
  input:hover {
    background: var(--hover);
  }
  input:focus {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  input[aria-invalid] {
    outline: 2px solid var(--bad);
  }
  .short:not(:focus-within) input {
    color: transparent;
  }
  .short:not(:focus-within)::after {
    display: grid;
    position: absolute;
    inset: 0;
    align-items: center;
    padding: var(--box, 0 4px);
    content: attr(data-short);
    pointer-events: none;
    white-space: nowrap;
  }
  .note {
    position: absolute;
    inset: 0 auto 0 6px;
    display: grid;
    align-items: center;
    color: var(--quiet);
    font-size: 12px;
    pointer-events: none;
  }
</style>
