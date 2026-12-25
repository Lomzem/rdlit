import {
  EditorSelection,
  EditorState,
  Transaction,
  type ChangeSpec,
  type Extension,
  type Text,
} from "@codemirror/state";
import { cursorCharRight, selectCharRight } from "@codemirror/commands";
import {
  Decoration,
  EditorView,
  keymap,
  MatchDecorator,
  ViewPlugin,
  type Command,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { CRLF, lineBreakAt } from "#lib/line-break.ts";

function isInside(text: Text, position: number) {
  if (position <= 0 || position >= text.length) return false;
  return text.sliceString(position - 1, position + 1, "\n") === CRLF;
}

function before(text: Text, position: number) {
  return isInside(text, position) ? position - 1 : position;
}

function lineBreakIn(text: Text, position: number) {
  const { from, to, number } = text.lineAt(position);
  const start = number > 1 ? text.line(number - 1).from : from;
  return lineBreakAt(text.sliceString(start, to + 1, "\n"), position - start);
}

/** An edit inside a line break takes the whole break, and a new break is like the one beside it. */
const wholeChanges = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.docChanged) return transaction;
  const { doc } = transaction.startState;
  const changes: ChangeSpec[] = [];
  let isWhole = true;
  transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    const text = inserted.sliceString(0, inserted.length, "\n");
    const change = {
      from: before(doc, from),
      to: to > from && isInside(doc, to) ? to + 1 : before(doc, to),
      insert: text.replaceAll(/\r?\n/gu, () => lineBreakIn(doc, from)),
    };
    isWhole &&= change.from === from && change.to === to && change.insert === text;
    changes.push(change);
  });
  if (isWhole) return transaction;
  const set = transaction.startState.changes(changes);
  return {
    changes: set,
    selection: transaction.startState.selection.map(set, 1),
    scrollIntoView: true,
    userEvent: transaction.annotation(Transaction.userEvent),
  };
});

/** The caret stays out of a line break. */
const wholeSelection = EditorState.transactionFilter.of((transaction) => {
  const { newDoc, newSelection } = transaction;
  const isWhole = newSelection.ranges.every(
    ({ anchor, head }) => !isInside(newDoc, anchor) && !isInside(newDoc, head),
  );
  if (isWhole) return transaction;
  const ranges = newSelection.ranges.map(({ anchor, head }) =>
    EditorSelection.range(before(newDoc, anchor), before(newDoc, head)),
  );
  const selection = EditorSelection.create(ranges, newSelection.mainIndex);
  return [transaction, { selection, sequential: true }];
});

function pastBreak(otherwise: Command, extend: boolean): Command {
  return (view) => {
    const { doc, selection } = view.state;
    const { anchor, head } = selection.main;
    if (!isInside(doc, head + 1) || (!extend && anchor !== head)) return otherwise(view);
    view.dispatch({
      selection: { anchor: extend ? anchor : head + 2, head: head + 2 },
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  };
}

const returns = new MatchDecorator({ regexp: /\r$/gu, decoration: Decoration.replace({}) });

const hiddenReturns = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = returns.createDeco(view);
    }
    update(update: ViewUpdate) {
      // `updateDeco` leaves the marks where they were if the edit is outside the drawn part.
      this.decorations = update.docChanged
        ? returns.createDeco(update.view)
        : returns.updateDeco(update, this.decorations);
    }
  },
  { decorations: ({ decorations }) => decorations },
);

/**
 * Offsets in the editor are offsets in the document, so a CR stays in the text of its line, but the
 * user meets each line break as one character. This changes what the user does, and so a
 * transaction from the document has to go past the filters.
 */
export const lineBreaks: Extension = [
  EditorState.lineSeparator.of("\n"),
  EditorView.clipboardInputFilter.of((pasted) => pasted.replaceAll(/\r\n?/gu, "\n")),
  wholeSelection,
  wholeChanges,
  hiddenReturns,
  keymap.of([
    {
      key: "ArrowRight",
      run: pastBreak(cursorCharRight, false),
      shift: pastBreak(selectCharRight, true),
    },
  ]),
];
