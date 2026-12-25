<script lang="ts">
  import BottomStrip from "#lib/ui/bottom-strip.svelte";
  import { timeOf, type Act, type Fact } from "./facts.ts";

  interface Props {
    fact: Fact;
    flash?: number;
    onact?: (act: Act) => void;
  }

  let { fact: shown, flash = 0, onact }: Props = $props();

  const { parts, time, isBad, isWaiting, acts } = $derived(shown);

  const LABELS: Readonly<Record<Act, string>> = {
    retry: "Retry",
    "take-over": "Take over",
    compare: "Compare",
    reload: "Reload",
    copy: "Save copy",
    discard: "Discard",
    keep: "Keep",
  };
</script>

<BottomStrip isBad={isBad === true} {flash}>
  {#snippet fact()}
    {#if isWaiting && acts.length === 0}<span aria-hidden="true">◷</span>{/if}
    {#each parts as part, index (part)}
      {#if index > 0}{" "}<span>·</span>{" "}{/if}<span>{part}</span>
    {/each}
    {" "}{#if time}<time datetime={time.toISOString()}>{timeOf(time)}</time>{/if}
  {/snippet}
  {#snippet actions()}
    {#each acts as act (act)}
      <button disabled={isWaiting && act === "take-over"} onclick={() => onact?.(act)}>
        {LABELS[act]}
      </button>
    {/each}
  {/snippet}
</BottomStrip>
