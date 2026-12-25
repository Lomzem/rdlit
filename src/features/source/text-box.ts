import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { EditorState, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, type KeyBinding } from "@codemirror/view";

/** A text in the box. A long one is costly to read, so nothing reads it before it needs to. */
export interface Written {
  readonly isBlank: boolean;
  readonly read: () => string;
}

export interface TextBoxOptions {
  readonly label: string;
  readonly text: string;
  /** The place to show and to select. */
  readonly at: number | undefined;
  /** Without it, the user can only read. */
  readonly onchange: ((written: Written) => void) | undefined;
}

const LINES_ABOVE = 2.5;
const LINE_BREAK = /\r\n?/gu;

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--fg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-source)",
    fontSize: "var(--box-size)",
    lineHeight: "var(--box-line)",
    scrollbarWidth: "none",
  },
  ".cm-content": { padding: "12px", caretColor: "var(--box-caret)" },
  ".cm-line": { padding: "0" },
  "&.cm-focused .cm-content ::selection, .cm-line::selection, .cm-line ::selection": {
    backgroundColor: "var(--focus)",
    color: "var(--bg)",
  },
  // The browser draws no selection for a line break.
  ".at-end::after": { content: '"\\00a0"', backgroundColor: "var(--focus)" },
});

const AT_END = Decoration.line({ class: "at-end" });

/** A mark for a place at the end of a line, which has no character to select. */
function markedEnd(place: number | undefined) {
  return EditorView.decorations.of(({ state: { doc } }) => {
    const line = place === undefined ? undefined : doc.lineAt(place);
    return line?.to === place && line ? Decoration.set(AT_END.range(line.from)) : Decoration.none;
  });
}

function writtenIn(doc: Text): Written {
  let isBlank = true;
  for (const line of doc.iterLines()) {
    isBlank = line.trim() === "";
    if (!isBlank) break;
  }
  return { isBlank, read: () => doc.toString() };
}

/** Without a caret, the arrows move the text. */
function scrollBy(lines: number): KeyBinding["run"] {
  return ({ scrollDOM, defaultLineHeight }) => {
    scrollDOM.scrollTop += lines * defaultLineHeight;
    return true;
  };
}

const scrollKeys: readonly KeyBinding[] = [
  { key: "ArrowDown", run: scrollBy(1) },
  { key: "ArrowUp", run: scrollBy(-1) },
];

/**
 * A plain box for a text of any length. It draws only the lines in view, because a `textarea` with a
 * text of some megabytes stops the page for seconds.
 */
export function startTextBox(host: HTMLElement, { label, text, at, onchange }: TextBoxOptions) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const own = text.replaceAll(LINE_BREAK, "\n");
  // The box has one character for each line break.
  const from = at === undefined ? 0 : text.slice(0, at).replaceAll(LINE_BREAK, "\n").length;
  const to = at === undefined ? 0 : Math.min(from + 1, own.length);
  const state = EditorState.create({
    doc: own,
    selection: { anchor: from, head: to },
    extensions: [
      theme,
      EditorState.readOnly.of(!onchange),
      EditorView.contentAttributes.of({
        "aria-label": label,
        "aria-readonly": String(!onchange),
        spellcheck: "false",
        // A phone would open its keyboard for a text that takes no keys.
        ...(!onchange && { inputmode: "none" }),
      }),
      ...(onchange ? [] : [markedEnd(at === undefined ? undefined : from)]),
      history(),
      EditorView.updateListener.of(({ docChanged, state: { doc } }) => {
        if (docChanged) onchange?.(writtenIn(doc));
      }),
      keymap.of([
        ...(onchange ? [] : scrollKeys),
        ...historyKeymap,
        ...defaultKeymap.filter(({ key }) => key !== "Escape"),
      ]),
    ],
  });
  const view = new EditorView({
    parent: root,
    root,
    state,
    scrollTo: EditorView.scrollIntoView(from, {
      y: "start",
      yMargin: LINES_ABOVE * Number.parseFloat(getComputedStyle(host).lineHeight),
    }),
  });
  view.focus();
  return () => view.destroy();
}
