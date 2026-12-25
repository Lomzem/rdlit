<script lang="ts">
  import { untrack } from "svelte";
  import type { Attachment } from "svelte/attachments";
  import type { Editable } from "#features/documents";
  import { startEditor, type Caret, type Editor } from "./editor.ts";

  interface Props {
    document: Editable;
    position: number;
    proportional: boolean;
    onready: (editor: Editor | undefined) => void;
    oncaret: (caret: Caret, isUser: boolean) => void;
    onrefuse: () => void;
  }

  let { document, position, proportional, onready, oncaret, onrefuse }: Props = $props();

  /** Starts once and follows no state: a new editor for each edit would lose the focus. */
  function start(of: Editable, at: number): Attachment<HTMLElement> {
    return (host) => {
      const editor = untrack(() =>
        startEditor(host, {
          document: of,
          position: at,
          oncaret: (caret, isUser) => oncaret(caret, isUser),
          onrefuse: () => onrefuse(),
        }),
      );
      untrack(() => onready(editor));
      return () => {
        onready(undefined);
        editor.destroy();
      };
    };
  }

  const attach = untrack(() => start(document, position));
</script>

<div class={["editor", { proportional }]} {@attach attach}></div>

<style>
  .editor {
    --editor-background: var(--bg);
    --editor-font: var(--font-source);
    --editor-size: 14px;
    --editor-line: 27px;
    --editor-gutter: 56px;
    --editor-number-pad: 14px;
    --editor-pad: 10px;
    height: 100%;
    min-height: 0;
    line-height: var(--editor-line);
  }
  .proportional {
    --editor-font: var(--font-label);
  }
  @media (width >= 1200px) {
    .editor {
      --editor-background: var(--pad);
      --editor-size: 13px;
      --editor-gutter: 38px;
      --editor-number-pad: 8px;
      --editor-pad: 8px;
    }
  }
  @media (width < 720px) {
    .editor {
      --editor-size: 12px;
      --editor-line: 24px;
      --editor-gutter: 32px;
      --editor-number-pad: 6px;
    }
  }
</style>
