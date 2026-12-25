import { RangeSet, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutterLineClass } from "@codemirror/view";

export interface Problem {
  readonly from: number;
  readonly to: number;
}

class BrokenLine extends GutterMarker {
  override elementClass = "broken-line";
}

const brokenLine = new BrokenLine();
const brokenPlace = Decoration.mark({ class: "broken-place" });

export const showHints = StateEffect.define<readonly Problem[]>();
export const showProblems = StateEffect.define<readonly Problem[]>();

/** A missing symbol has no text of its own, so the character before it gets the mark. */
function placeOf(text: Text, { from, to }: Problem) {
  const line = text.lineAt(Math.min(from, text.length));
  const end = Math.max(line.from, Math.min(to, line.to));
  const start = Math.min(from, end);
  return start < end ? { from: start, to: end } : { from: Math.max(line.from, end - 1), to: end };
}

function marksOf(text: Text, problems: readonly Problem[]) {
  const places = problems.map((problem) => placeOf(text, problem));
  return {
    places: Decoration.set(
      places.filter(({ from, to }) => from < to).map(({ from, to }) => brokenPlace.range(from, to)),
      true,
    ),
    lines: RangeSet.of(
      places.map(({ from }) => brokenLine.range(text.lineAt(from).from)),
      true,
    ),
  };
}

/** Marks the errors. The marks move with the text until the next list comes. */
export const problemMarks = StateField.define({
  create: ({ doc }) => marksOf(doc, []),
  update: ({ places, lines }, transaction) => {
    const effect = transaction.effects.find((entry) => entry.is(showProblems));
    if (effect?.is(showProblems)) return marksOf(transaction.newDoc, effect.value);
    if (!transaction.docChanged) return { places, lines };
    return {
      places: places.map(transaction.changes),
      lines: lines.map(transaction.changes),
    };
  },
  provide: (field) => [
    EditorView.decorations.from(field, ({ places }) => places),
    gutterLineClass.from(field, ({ lines }) => lines),
  ],
});

const hintPlace = Decoration.mark({ class: "hint-place" });

/** A quiet line below what is unusual but no error. */
export const hintMarks = StateField.define({
  create: () => Decoration.none,
  update: (places, transaction) => {
    const effect = transaction.effects.find((entry) => entry.is(showHints));
    if (!effect?.is(showHints)) return places.map(transaction.changes);
    const { length } = transaction.newDoc;
    const inside = effect.value.filter(({ from, to }) => from < to && to <= length);
    return Decoration.set(
      inside.map(({ from, to }) => hintPlace.range(from, to)),
      true,
    );
  },
  provide: (field) => EditorView.decorations.from(field),
});
