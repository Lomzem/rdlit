import { defaultKeymap, insertNewlineKeepIndent } from "@codemirror/commands";
import {
  Annotation,
  EditorSelection,
  EditorState,
  Prec,
  Transaction,
  type ChangeSet,
  type Text,
} from "@codemirror/state";
import {
  EditorView,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type ViewUpdate,
} from "@codemirror/view";
import { changeSetOf, changesOf, type Change, type Editable } from "#features/documents";
import { lineBreaks } from "./line-breaks.ts";
import { hintMarks, problemMarks, showHints, showProblems, type Problem } from "./marks.ts";
import { theme } from "./theme.ts";

const NEW_STEP_AFTER = 1_000;
const LINES_ABOVE = 4;

export interface Caret {
  readonly position: number;
  readonly line: number;
  readonly column: number;
}

export interface EditorOptions {
  readonly document: Editable;
  readonly position: number;
  /** `isUser` is false if the caret only follows the map or an undo step. */
  readonly oncaret: (caret: Caret, isUser: boolean) => void;
  /** The user typed, but another tab writes the document. */
  readonly onrefuse: () => void;
}

export interface Editor {
  readonly focus: () => void;
  readonly moveTo: (position: number) => void;
  readonly mark: (problems: readonly Problem[]) => void;
  /** Underlines what is unusual. */
  readonly hint: (places: readonly Problem[]) => void;
  readonly destroy: () => void;
}

const fromDocument = Annotation.define<boolean>();

/** Names the undo step of an edit. Typing in one place without a pause is one step. */
function startSteps() {
  let [step, kind, end, time] = [0, "", -1, 0];
  return ({ transactions, changes }: ViewUpdate) => {
    const event = transactions.find(({ docChanged }) => docChanged);
    const next = event?.annotation(Transaction.userEvent)?.split(".").slice(0, 2).join(".") ?? "";
    const now = performance.now();
    let [from, to] = [Infinity, 0];
    changes.iterChanges((fromA, toA, _fromB, toB) => {
      from = Math.min(from, fromA, toA);
      to = Math.max(to, toB);
      if (toA === end) from = end;
    });
    const isSame = next === kind && from === end && now - time < NEW_STEP_AFTER;
    if (!isSame || !/^(?:input\.type|delete\.)/u.test(next)) step += 1;
    [kind, end, time] = [next, to, now];
    return `source-${step}`;
  };
}

/** Whether an edit leaves every word as it is. */
function isOnlyLayout(changes: ChangeSet, text: Text) {
  let isLayout = true;
  changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const words = text.sliceString(from, to) + inserted.sliceString(0);
    isLayout &&= words.trim() === "";
  });
  return isLayout;
}

/** Without a caret in view, the editor holds the first line of the view by itself. */
function holdCaret(view: EditorView, changes: ChangeSet) {
  const { head } = view.state.selection.main;
  const caret = view.coordsAtPos(head);
  const { top, bottom } = view.scrollDOM.getBoundingClientRect();
  if (!caret || caret.top < top || caret.bottom > bottom) return [];
  const target = changes.mapPos(head);
  return EditorView.scrollIntoView(target, { y: "start", yMargin: caret.top - top });
}

/** Shows an edit from outside, and goes to its end if the user wants to see it. */
function showEdit(view: EditorView, edits: readonly Change[], follows: boolean) {
  const last = edits.at(-1);
  if (!last) return;
  const changes = changeSetOf(edits, view.state.doc.length);
  // A filter would make a transaction without the annotation, which counts as typing.
  const own = { changes, annotations: fromDocument.of(true), filter: false };
  if (!follows) {
    view.dispatch(own);
    return;
  }
  // A new layout is all over the text, so the caret stays at its word and at its place in the view.
  if (isOnlyLayout(changes, view.state.doc)) {
    view.dispatch({ ...own, effects: holdCaret(view, changes) });
    return;
  }
  const end = Math.min(last.from + last.insert.length, changes.newLength);
  view.dispatch({
    ...own,
    selection: EditorSelection.cursor(end),
    scrollIntoView: true,
  });
}

function caretOf({ doc, selection }: EditorState): Caret {
  const position = selection.main.head;
  const line = doc.lineAt(position);
  return { position, line: line.number, column: position - line.from + 1 };
}

/** A document that takes no edits would not know what the user typed. */
function takenChanges({ document, onrefuse }: EditorOptions) {
  return EditorState.changeFilter.of((change) => {
    if (!change.docChanged || change.annotation(fromDocument) === true) return true;
    if (document.view().access === "write") return true;
    onrefuse();
    return false;
  });
}

/**
 * An editor for a document. The root is a shadow root, because the policy of the page refuses the
 * style elements that the editor makes in a page.
 */
export function startEditor(host: HTMLElement, options: EditorOptions): Editor {
  const { document, position, oncaret } = options;
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const text = document.text();
  const stepOf = startSteps();
  const lineHeight = Number.parseFloat(getComputedStyle(host).lineHeight);
  let isOwn = false;
  let shownAccess = document.view().access;

  /**
   * Shows the target below four other lines. The editor knows the real heights only of the lines it
   * has drawn, so each step can need a correction. The key makes a new target replace an older one.
   */
  function scrollTo(target: number, corrections = 3) {
    view.requestMeasure({
      key: "scroll",
      read: () => view.lineBlockAt(target).top - view.scrollDOM.scrollTop,
      write: (distance) => {
        const missing = distance - LINES_ABOVE * lineHeight;
        if (Math.abs(missing) < 1) return;
        view.scrollDOM.scrollTop += missing;
        if (corrections > 0) scrollTo(target, corrections - 1);
      },
    });
  }

  function listen(update: ViewUpdate) {
    const isUser = !update.transactions.some((entry) => entry.annotation(fromDocument));
    if (update.docChanged && isUser) {
      isOwn = true;
      document.edit(changesOf(update.changes), stepOf(update));
      isOwn = false;
    }
    if (update.docChanged || update.selectionSet) oncaret(caretOf(update.state), isUser);
  }

  const view = new EditorView({
    parent: root,
    root,
    state: EditorState.create({
      doc: text,
      selection: { anchor: position },
      extensions: [
        takenChanges(options),
        lineBreaks,
        lineNumbers(),
        highlightActiveLineGutter(),
        hintMarks,
        problemMarks,
        theme,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of(() => ({
          "aria-label": "SystemRDL",
          "aria-readonly": String(document.view().access !== "write"),
          spellcheck: "false",
        })),
        EditorView.updateListener.of(listen),
        // A dialog can return focus without a DOM selection. Restore it before the next key.
        EditorView.domEventObservers({ focus: (_event, editor) => editor.focus() }),
        Prec.high(keymap.of([{ key: "Enter", run: insertNewlineKeepIndent }])),
        keymap.of(defaultKeymap.filter(({ key }) => key !== "Escape")),
      ],
    }),
  });
  oncaret(caretOf(view.state), false);
  scrollTo(position);

  const unsubscribe = document.subscribe(({ changes, view: { access } }) => {
    if (access !== shownAccess) {
      shownAccess = access;
      view.dispatch({});
    }
    // The caret of a tab that reads along stays where its user put it.
    if (!isOwn && changes.length > 0) showEdit(view, changes, access === "write");
  });

  return {
    focus: () => view.focus(),
    moveTo: (target) => {
      const block = view.lineBlockAt(target);
      const { scrollTop, clientHeight } = view.scrollDOM;
      const isVisible = block.top >= scrollTop && block.bottom <= scrollTop + clientHeight;
      view.dispatch({
        selection: { anchor: target },
        annotations: fromDocument.of(true),
      });
      if (!isVisible) scrollTo(target);
    },
    mark: (problems) => view.dispatch({ effects: showProblems.of(problems) }),
    hint: (places) => view.dispatch({ effects: showHints.of(places) }),
    destroy: () => {
      unsubscribe();
      view.destroy();
    },
  };
}
