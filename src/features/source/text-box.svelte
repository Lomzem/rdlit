<script lang="ts">
  import { untrack } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import { startTextBox, type Written } from "./text-box.ts";

  interface Props {
    label: string;
    text?: string;
    /** The place to show and to select. */
    at?: number | undefined;
    /** Without it, the user can only read. */
    onchange?: (written: Written) => void;
  }

  let { label, text = "", at, onchange }: Props = $props();

  function start(shown: string, place: number | undefined): Attachment<HTMLElement> {
    return (host) => untrack(() => startTextBox(host, { label, text: shown, at: place, onchange }));
  }

  const attach = $derived(start(text, at));
</script>

<div class={{ readonly: !onchange }} data-text {@attach attach}></div>

<style>
  div {
    --box-size: 13px;
    --box-line: 24px;
    --box-caret: var(--focus);
    height: 100%;
    min-width: 0;
    min-height: 0;
    line-height: var(--box-line);
  }
  .readonly {
    --box-caret: transparent;
  }
  div:focus-within {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
  @media (width <= 1160px) {
    div {
      --box-size: 12px;
    }
  }
  @media (width < 720px) {
    div {
      --box-line: 18px;
    }
  }
</style>
