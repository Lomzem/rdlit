<script lang="ts">
  interface Props {
    key: "software" | "hardware";
    value: string;
    codes: readonly string[];
    label: string;
    tabindex: number;
    disabled: boolean;
    onchange: (code: string) => void;
  }

  let { key, value, codes, label, tabindex, disabled, onchange }: Props = $props();

  const options = $derived(codes.includes(value) ? codes : [...codes, value]);
</script>

<select
  data-key={key}
  aria-label={label}
  {tabindex}
  {disabled}
  {value}
  onchange={(event) => onchange(event.currentTarget.value)}
>
  {#each options as code (code)}<option value={code}>{code}</option>{/each}
</select>

<style>
  select {
    width: 100%;
    height: 100%;
    padding: 0 3px;
    appearance: none;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font: inherit;
  }
  select:hover:not(:disabled) {
    background: var(--hover);
  }
  select:focus {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  @supports (appearance: base-select) {
    select,
    select::picker(select) {
      appearance: base-select;
    }
    select {
      gap: 0;
      align-items: center;
      min-height: 0;
      border: 0;
      border-radius: 0;
    }
    select::picker-icon {
      color: var(--focus);
      content: "⌄";
      font-size: 12px;
      opacity: 0;
    }
    select:is(:hover, :focus)::picker-icon {
      opacity: 1;
    }
    select::picker(select) {
      min-width: 86px;
      border: 1px solid var(--line);
      background: var(--pad);
      color: var(--fg);
    }
    option {
      height: 36px;
      padding: 0 12px;
    }
    option:is(:hover, :focus) {
      background: var(--hover);
      outline: none;
    }
    option:checked {
      background: var(--track);
    }
    option::checkmark {
      color: var(--focus);
    }
  }
  @media (width < 720px) {
    select::picker-icon {
      display: none;
    }
  }
</style>
