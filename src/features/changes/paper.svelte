<script lang="ts">
  import type { Changes } from "./changes.svelte.ts";

  let { changes }: { changes: Changes } = $props();

  const isPaste = $derived(changes.screen === "paste");
  const older = $derived(changes.shownText);

  let pasted = $state("");

  function compare() {
    changes.compareWithPaste(pasted);
  }
</script>

<section aria-label={isPaste ? "Previous version" : older?.name}>
  <div class="bar">
    <span class="name">{isPaste ? "Previous version" : older?.name}</span>
    {#if isPaste}
      <button disabled={pasted.trim() === ""} onclick={compare}>Compare</button>
    {:else}
      <button onclick={() => changes.open("versions")}>Versions</button>
    {/if}
    <button class="close" aria-label="Close" onclick={() => changes.escape()}>×</button>
  </div>
  {#if isPaste}
    <textarea
      aria-label="Previous version"
      wrap="off"
      spellcheck="false"
      bind:value={pasted}
      {@attach (box) => box.focus()}
    ></textarea>
  {:else}
    <textarea
      aria-label="Previous version"
      wrap="off"
      spellcheck="false"
      readonly
      value={older?.base.text}
      {@attach (box) => changes.showIssue(box)}
    ></textarea>
  {/if}
</section>

<style>
  section {
    display: grid;
    position: absolute;
    inset: calc(var(--axis) + 129px) var(--edge) calc(max(1, var(--strips)) * var(--strip))
      var(--inset);
    z-index: 5;
    grid-template-rows: 46px minmax(0, 1fr);
    border-block: 1px solid var(--line);
    background: var(--bg);
  }
  .bar {
    display: flex;
    gap: 32px;
    align-items: center;
    min-width: 0;
    padding: 0 12px;
    background: var(--hover);
  }
  .name {
    flex: 1;
    overflow: hidden;
    font-size: 15px;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button {
    height: 36px;
    color: var(--focus);
    font-size: 15px;
  }
  button:disabled {
    color: var(--quiet);
  }
  .close {
    width: 36px;
    padding: 0;
    font-size: 20px;
    text-align: center;
  }
  textarea {
    padding: 12px;
    border: 0;
    outline: none;
    background: var(--bg);
    color: var(--fg);
    font: 13px/24px var(--font-source);
    resize: none;
  }
  textarea:focus {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
  @media (width <= 1160px) {
    section {
      top: calc(var(--axis) + 125px);
    }
    textarea {
      font-size: 12px;
    }
  }
  @media (width < 720px) {
    section {
      top: calc(var(--axis) + 67px);
      grid-template-rows: 42px minmax(0, 1fr);
    }
    .bar {
      gap: 4px;
      padding: 0 4px;
    }
    button {
      height: 44px;
      padding: 0 7px;
      font-size: 14px;
    }
    .close {
      width: 38px;
      font-size: 22px;
    }
    .name {
      font-size: 14px;
    }
    textarea {
      line-height: 18px;
    }
  }
</style>
