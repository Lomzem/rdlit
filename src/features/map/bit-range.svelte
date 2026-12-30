<script lang="ts">
  import { bitsText, type Bits, type Field, type Sheet } from "#features/compile";
  import type { Editing } from "#features/edit";
  import { endpoints, slideTo } from "./bit-range.ts";

  interface Props {
    editing: Editing;
    sheet: Sheet;
    node: number;
    field: Field;
    box: { field: number; key: "bits" };
    onfinish: () => void;
  }

  let { editing, sheet, node, field, box, onfinish }: Props = $props();

  const ends = ["msb", "lsb"] as const;
  const width = $derived(sheet.width(node));
  const last = $derived(width - 1);
  const msb0 = $derived(sheet.isMsb0(node));
  const bits = $derived(endpoints(editing.textIn(box) ?? field.bits));
  const physical = $derived(sheet.numbered(node, bits));
  const count = $derived(physical.msb - physical.lsb + 1);
  const occupied = $derived(
    (editing.register?.fields ?? []).filter((_, index) => index !== box.field),
  );
  const error = $derived.by(() => {
    if (!editing.isWrong(box)) return undefined;
    if (bits.msb < 0 || bits.lsb < 0) return "Min bit 0";
    return editing.error;
  });

  function change(end: keyof Bits, value: number) {
    const next = { ...bits, [end]: value };
    const { msb, lsb } = next;
    const text =
      Number.isFinite(msb) && Number.isFinite(lsb)
        ? bitsText(next)
        : `${Number.isFinite(msb) ? msb : ""}:${Number.isFinite(lsb) ? lsb : ""}`;
    editing.type(box, text);
  }

  function slide(end: keyof Bits, input: HTMLInputElement) {
    input.valueAsNumber = slideTo(bits, end, input.valueAsNumber, width, msb0);
    change(end, input.valueAsNumber);
  }

  function cancel() {
    if (editing.textIn(box) !== undefined) editing.cancel();
    onfinish();
  }

  function apply() {
    if (error || !editing.canEdit) return;
    if (editing.textIn(box) === undefined || editing.commit()) onfinish();
  }

  function keydown(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.isComposing) {
      event.preventDefault();
      apply();
    }
  }

  function show(dialog: HTMLDialogElement) {
    dialog.showModal();
    const first = dialog.querySelector("input");
    first?.focus();
    first?.select();
    const anchor = dialog.parentElement;
    function position() {
      if (!anchor) return;
      const { left, top, bottom } = anchor.getBoundingClientRect();
      const { offsetWidth, offsetHeight } = dialog;
      const below = bottom + 6;
      const y = below + offsetHeight <= innerHeight - 8 ? below : top - 6 - offsetHeight;
      dialog.style.setProperty(
        "--left",
        `${Math.max(8, Math.min(left, innerWidth - offsetWidth - 8))}px`,
      );
      dialog.style.setProperty("--top", `${Math.max(8, y)}px`);
    }
    position();
    window.addEventListener("resize", position);
    return () => {
      window.removeEventListener("resize", position);
      dialog.close();
    };
  }
</script>

<dialog
  data-range
  data-keeps-draft
  aria-label="{field.name} bit range"
  closedby="any"
  oncancel={cancel}
  onkeydown={keydown}
  {@attach show}
>
  <div class="summary">
    <strong title={field.name}>{field.name}</strong>
    <output>
      {Number.isInteger(count) && count > 0 ? `${count} ${count === 1 ? "bit" : "bits"}` : "—"}
    </output>
  </div>
  <div class="numbers">
    {#each ends as end (end)}
      {const label = $derived(end.toUpperCase())}
      {const value = $derived(bits[end])}
      <div>
        <label for="bit-{end}">{label}</label>
        <div class="stepper">
          <button
            tabindex="-1"
            aria-label="Decrease {label}"
            disabled={!(value > 0)}
            onclick={() => change(end, value - 1)}
          >
            −
          </button>
          <input
            id="bit-{end}"
            type="number"
            min="0"
            max={last}
            inputmode="numeric"
            aria-invalid={error ? "true" : undefined}
            aria-describedby="range-error"
            value={Number.isFinite(value) ? value : ""}
            oninput={({ currentTarget }) => change(end, currentTarget.valueAsNumber)}
          />
          <button
            tabindex="-1"
            aria-label="Increase {label}"
            disabled={!(value < last)}
            onclick={() => change(end, value + 1)}
          >
            +
          </button>
        </div>
      </div>
    {/each}
  </div>
  <div class={["scale", { invalid: error !== undefined }]} style:--width={width}>
    <div class="track" aria-hidden="true">
      {#each occupied as other (other.name)}
        <span
          class="occupied"
          title="{other.name} [{other.bits}]"
          style:--msb={other.msb}
          style:--lsb={other.lsb}
        ></span>
      {/each}
      {#if count > 0}
        <span class="selection" style:--msb={physical.msb} style:--lsb={physical.lsb}></span>
      {/if}
    </div>
    {#each ends as end (end)}
      <input
        type="range"
        aria-label={end.toUpperCase()}
        class={end}
        dir={msb0 ? "ltr" : "rtl"}
        min="0"
        max={last}
        value={Number.isFinite(bits[end]) ? bits[end] : 0}
        oninput={({ currentTarget }) => slide(end, currentTarget)}
      />
    {/each}
  </div>
  <div class="ruler" aria-hidden="true">
    {#each [0, 1, 2, 3, 4] as mark (mark)}
      {const bit = $derived(Math.min(last, Math.round((mark * width) / 4)))}
      <span>{msb0 ? bit : last - bit}</span>
    {/each}
  </div>
  <div class="actions">
    {#if !error && occupied.length}
      <span
        class="legend"
        title={occupied.map((other) => `${other.name} [${other.bits}]`).join("\n")}
      >
        Occupied
      </span>
    {/if}
    <span id="range-error" class="error" role="alert" title={error}>{error ?? ""}</span>
    <button onclick={cancel}>Cancel</button>
    <button class="apply" disabled={!!error} onclick={apply}>Apply</button>
  </div>
</dialog>

<style>
  dialog {
    position: fixed;
    inset: var(--top, 0) auto auto var(--left, 0);
    margin: 0;
    width: min(366px, 100vw - 16px);
    max-width: none;
    max-height: calc(100dvh - 16px);
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--bg);
    color: var(--fg);
    box-shadow: 0 6px 20px color-mix(in srgb, var(--fg) 14%, transparent);
    padding: 14px 16px 12px;
    font: 14px var(--font-label);
    text-align: left;
    font-variant-numeric: tabular-nums;
  }
  dialog::backdrop {
    background: transparent;
  }
  .summary,
  .actions,
  .ruler {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  strong,
  .error {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  strong {
    font: 15px var(--font-source);
  }
  output {
    color: var(--focus);
    flex: none;
    font-weight: 600;
  }
  .numbers {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    margin-top: 10px;
  }
  label {
    color: var(--quiet);
    font-weight: 500;
    font-size: 13px;
  }
  .stepper {
    display: grid;
    grid-template-columns: 34px minmax(0, 1fr) 34px;
    background: var(--input-bg);
    border: 1px solid var(--line);
    border-radius: 4px;
    margin-top: 3px;
  }
  button {
    height: 34px;
    border-radius: 3px;
    text-align: center;
    color: var(--focus);
    font-weight: 500;
  }
  button:hover:enabled {
    background: var(--hover);
  }
  .stepper button {
    font-size: 19px;
  }
  input[type="number"] {
    appearance: textfield;
    min-width: 0;
    font: 16px var(--font-source);
    text-align: center;
    border-inline: 1px solid var(--line-subtle);
  }
  input[type="number"]::-webkit-inner-spin-button,
  input[type="number"]::-webkit-outer-spin-button {
    appearance: none;
  }
  input[type="number"]:focus {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .scale {
    --accent: var(--focus);
    --thumb: 22px;
    position: relative;
    margin: 12px 4px 0;
    padding-block: 24px;
  }
  .invalid {
    --accent: var(--bad);
  }
  .track {
    position: relative;
    height: 16px;
    background: var(--track);
    overflow: hidden;
  }
  .track span,
  .track::after {
    position: absolute;
    inset: 0;
  }
  .track span {
    left: calc(100% * (var(--width) - 1 - var(--msb)) / var(--width));
    width: calc(100% * (var(--msb) - var(--lsb) + 1) / var(--width));
    min-width: 2px;
  }
  .legend {
    color: var(--quiet);
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .legend::before {
    content: "";
    width: 14px;
    height: 10px;
  }
  .occupied,
  .legend::before {
    background: repeating-linear-gradient(-45deg, var(--line-strong) 0 2px, var(--line) 2px 5px);
  }
  .selection {
    background: var(--accent);
  }
  .track::after {
    content: "";
    pointer-events: none;
    background: linear-gradient(to left, var(--pad) 1px, transparent 1px) repeat-x;
    background-size: calc(100% / min(var(--width), 64)) 100%;
  }
  input[type="range"] {
    appearance: none;
    cursor: ew-resize;
    touch-action: none;
    position: absolute;
    left: calc(50% / var(--width) - var(--thumb) / 2);
    width: calc(100% - 100% / var(--width) + var(--thumb));
    height: 28px;
    background: transparent;
  }
  .msb {
    top: 0;
  }
  .lsb {
    bottom: 0;
  }
  input[type="range"]::-webkit-slider-thumb {
    appearance: none;
    width: var(--thumb);
    height: 18px;
    border: 1px solid var(--pad);
    border-radius: 4px;
    background: linear-gradient(
        90deg,
        var(--focus-ink) 1px,
        transparent 1px 4px,
        var(--focus-ink) 4px
      )
      center / 5px 8px no-repeat var(--accent);
  }
  input[type="range"]::-moz-range-thumb {
    box-sizing: border-box;
    width: var(--thumb);
    height: 18px;
    border: 1px solid var(--pad);
    border-radius: 4px;
    background: linear-gradient(
        90deg,
        var(--focus-ink) 1px,
        transparent 1px 4px,
        var(--focus-ink) 4px
      )
      center / 5px 8px no-repeat var(--accent);
  }
  .ruler {
    font: 12px var(--font-number);
    color: var(--quiet);
  }
  .actions {
    border-top: 1px solid var(--line);
    padding-top: 10px;
    margin-top: 14px;
  }
  .error {
    flex: 1;
    font-size: 13px;
    color: var(--bad);
  }
  .actions button {
    padding-inline: 12px;
  }
  .apply {
    background: var(--focus);
    color: var(--focus-ink);
  }
  .apply:hover:enabled {
    background: color-mix(in srgb, var(--focus), var(--fg) 25%);
  }
</style>
