import { Effect } from "effect";
import { startCompiler, type Compiler, type MapEdit, type Settle } from "#features/compile";
import { Editing } from "#features/edit";
import { Cursor } from "#features/selection";
import { documentOf } from "./document.ts";
import { nodeNamed } from "./sheet.ts";
import { Shown } from "./shown.svelte.ts";

type How = "done" | "refused" | "dropped";

interface Hooks {
  /** Tells how each edit of the map ends. */
  readonly onEnd?: (edit: MapEdit | undefined, how: How) => void;
}

/** The real document, loop, selection and boxes, joined as `session.svelte.ts` does it. */
export const startBoxes = Effect.fnUntraced(function* (text: string, { onEnd }: Hooks = {}) {
  const document = yield* documentOf(text);
  const shown = new Shown();
  const said: string[] = [];
  const update = () => {
    if (shown.selected && !cursor.selected) editing.follow(shown.selected, undefined);
    shown.selected = cursor.selected;
  };
  const cursor = new Cursor(document, () => compiler);
  const compiler: Compiler = yield* startCompiler(document, ({ sheet }) => {
    if (sheet !== shown.sheet) {
      const before = shown.selected;
      shown.sheet = sheet;
      cursor.renew();
      if (before) editing.follow(before, cursor.selected);
    }
    update();
  });
  document.subscribe(update);

  function change(edits: readonly MapEdit[], settle: Settle) {
    const [edit] = edits;
    const drop = compiler.change(edits, (refusal) => {
      onEnd?.(edit, refusal === undefined ? "done" : "refused");
      settle(refusal);
    });
    return () => {
      const isDropped = drop();
      if (isDropped) onEnd?.(edit, "dropped");
      return isDropped;
    };
  }

  const editing: Editing = new Editing({
    sheet: () => shown.sheet,
    selected: () => shown.selected,
    addressOf: (node) => shown.sheet?.address(node) ?? 0n,
    canEdit: () => true,
    declared: (declaration) => compiler.declared(declaration),
    change,
    changed: compiler.changed,
    preview: () => undefined,
    focus: () => undefined,
    refuse: (reason) => said.push(reason),
  });

  function select(name: string, field: number) {
    if (shown.sheet) cursor.select({ node: nodeNamed(shown.sheet, name), field });
    update();
  }

  return { document, compiler, editing, shown, said, select };
});
