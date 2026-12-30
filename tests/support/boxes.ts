import { Effect } from "effect";
import { Arranging } from "#features/arrange";
import {
  assignmentsTo,
  startCompiler,
  type Compiler,
  type Declaration,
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
  /** What each deletion tells at once, so that it asks the Worker nothing. */
  readonly assignments?: number;
  /** Creation follows the opened field. Edits abstracts away the neighbour after deletion. */
  readonly followOpen?: boolean;
  /** The field whose enums the page asks for, when not deleting. */
  readonly enumsFor?: (selected: Declaration | undefined) => Declaration | undefined;
}

function enumsIn(shown: Shown, field: Declaration) {
  const { enums, sheet } = shown.compiled;
  return sheet && enums?.isOf(sheet, field) ? enums : undefined;
}

function makeArranging(
  shown: Shown,
  cursor: Cursor,
  compiler: Compiler,
  editing: Editing,
  {
    assignments,
    followOpen,
    change,
    update,
  }: {
    readonly assignments: number | undefined;
    readonly followOpen: boolean;
    readonly change: (edits: readonly MapEdit[], settle: Settle) => () => boolean;
    readonly update: () => void;
  },
) {
  return new Arranging({
    sheet: () => shown.sheet,
    selected: () => shown.selected,
    chosen: () => shown.chosen,
    choose: (nodes) => {
      cursor.choose(nodes);
      shown.chosen = cursor.chosen;
    },
    elementOf: () => 0,
    declared: (declaration) => compiler.declared(declaration),
    assignmentsTo: (nodes) => assignments ?? assignmentsTo(shown.compiled, nodes),
    ask: () => compiler.ask(),
    change,
    select: (node) => {
      cursor.select({ node, field: -1 });
      update();
    },
    show: () => Promise.resolve(),
    open: (node, field) => {
      if (followOpen) {
        cursor.select({ node, field });
        update();
      }
      return Promise.resolve();
    },
    between: () => [],
    askFolder: () => undefined,
    editing,
  });
}

/** The real loop, selection, boxes and commands, joined as `session.svelte.ts` does it. */
export const startBoxes = Effect.fnUntraced(function* (
  document: Editable,
  { onEnd, assignments, enumsFor, followOpen = false }: Hooks = {},
) {
  const shown = new Shown();
  const said: string[] = [];
  const update = () => {
    shown.selected = cursor.selected;
  };
  const cursor = new Cursor(document, () => compiler);
  const places = new Places(() => compiler);
  document.subscribe(({ changes }) => editing.move(changes));
  const compiler: Compiler = yield* startCompiler(
    document,
    (compiled) => {
      const { sheet } = compiled;
      shown.compiled = compiled;
      if (sheet !== shown.sheet) {
        shown.sheet = sheet;
        cursor.renew();
        editing.renew();
        shown.chosen = cursor.chosen;
      }
      update();
      arranging.update();
    },
    () => {
      const { deleting } = arranging;
      if (deleting && assignments === undefined) return { about: "assignments", places: deleting };
      const field = enumsFor?.(shown.selected);
      return field && shown.sheet
        ? { about: "enums", places: [shown.sheet.fieldPlace(field)] }
        : undefined;
    },
  );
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
    enumsOf: (field) => enumsIn(shown, field),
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

  const arranging = makeArranging(shown, cursor, compiler, editing, {
    assignments,
    followOpen,
    change,
    update,
  });

  const select = (name: string, field: string) => {
    const { sheet } = shown;
    if (sheet) cursor.select(fieldNamed(sheet, name, field));
    update();
  };

  const undo = () => {
    arranging.forget();
    if (!editing.cancel() && !arranging.dropPending() && !compiler.dropLast()) document.undo();
  };

  return { document, compiler, editing, arranging, shown, said, select, undo };
});
