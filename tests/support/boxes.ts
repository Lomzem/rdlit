import { Effect } from "effect";
import { Arranging } from "#features/arrange";
import {
  startCompiler,
  type Compiler,
  type Ending,
  type MapEdit,
  type Settle,
} from "#features/compile";
import type { Editable } from "#features/documents";
import { Editing } from "#features/edit";
import { Cursor, Places } from "#features/selection";
import { fieldNamed } from "./sheet.ts";
import { Shown } from "./shown.svelte.ts";

interface Hooks {
  /** Tells how each edit of the map ends. */
  readonly onEnd?: (edit: MapEdit | undefined, how: Ending["how"]) => void;
}

/** The real loop, selection, boxes and commands, joined as `session.svelte.ts` does it. */
export const startBoxes = Effect.fnUntraced(function* (document: Editable, { onEnd }: Hooks = {}) {
  const shown = new Shown();
  const said: string[] = [];
  const update = () => {
    shown.selected = cursor.selected;
  };
  const cursor = new Cursor(document, () => compiler);
  const places = new Places(() => compiler);
  document.subscribe(({ changes }) => editing.move(changes));
  const compiler: Compiler = yield* startCompiler(document, ({ sheet }) => {
    if (sheet !== shown.sheet) {
      shown.sheet = sheet;
      cursor.renew();
      editing.renew();
      shown.chosen = cursor.chosen;
    }
    update();
  });
  yield* Effect.acquireRelease(
    Effect.sync(() => document.subscribe(update)),
    (unsubscribe) => Effect.sync(unsubscribe),
  );

  function change(edits: readonly MapEdit[], settle: Settle) {
    const [edit] = edits;
    return compiler.change(edits, (ending) => {
      onEnd?.(edit, ending.how);
      settle(ending);
    });
  }

  const editing: Editing = new Editing({
    sheet: () => shown.sheet,
    selected: () => shown.selected,
    elementOf: () => 0,
    isOpen: () => true,
    canEdit: () => true,
    declared: (declaration) => compiler.declared(declaration),
    placeOf: (declaration) => places.of(declaration),
    find: (place) => places.find(place),
    enumsOf: () => undefined,
    change,
    isChanging: () => compiler.compiled().hasPending,
    changed: compiler.changed,
    preview: () => undefined,
    focus: ({ field }) => {
      if (shown.selected) cursor.select({ node: shown.selected.node, field });
      update();
    },
    refuse: (reason) => said.push(reason),
  });

  const arranging = new Arranging({
    sheet: () => shown.sheet,
    selected: () => shown.selected,
    chosen: () => shown.chosen,
    choose: (nodes) => {
      cursor.choose(nodes);
      shown.chosen = cursor.chosen;
    },
    elementOf: () => 0,
    declared: (declaration) => compiler.declared(declaration),
    change,
    select: (node) => {
      cursor.select({ node, field: -1 });
      update();
    },
    show: () => Promise.resolve(),
    open: () => Promise.resolve(),
    between: () => [],
    askFolder: () => undefined,
    editing,
  });

  /** The name of a field is the way to it, because its number changes. */
  function select(name: string, field: string) {
    const { sheet } = shown;
    if (sheet) cursor.select(fieldNamed(sheet, name, field));
    update();
  }

  function undo() {
    arranging.forget();
    if (!editing.cancel() && !compiler.dropLast()) document.undo();
  }

  return { document, compiler, editing, arranging, shown, said, select, undo };
});
