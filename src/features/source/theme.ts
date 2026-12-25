import { EditorView } from "@codemirror/view";

/** The style sheet of the page does not reach the editor, but its custom properties do. */
export const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--editor-background)", color: "var(--fg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--editor-font)",
    fontSize: "var(--editor-size)",
    lineHeight: "var(--editor-line)",
    overflowX: "hidden",
    scrollbarWidth: "none",
  },
  ".cm-content": { padding: "0", caretColor: "var(--focus)" },
  ".cm-line": { padding: "0 10px 0 calc(var(--editor-pad) + 6ch)", textIndent: "-6ch" },
  "&.cm-focused .cm-content ::selection, .cm-line::selection, .cm-line ::selection": {
    backgroundColor: "var(--focus)",
    color: "var(--bg)",
  },
  ".cm-gutters": {
    width: "var(--editor-gutter)",
    border: "none",
    backgroundColor: "var(--editor-background)",
    color: "var(--quiet)",
    fontFamily: "var(--font-label)",
    fontSize: "13px",
  },
  ".cm-lineNumbers": { width: "100%" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 var(--editor-number-pad) 0 0", minWidth: "0" },
  ".cm-lineNumbers .cm-gutterElement.cm-activeLineGutter": {
    backgroundColor: "transparent",
    boxShadow: "inset -3px 0 var(--focus)",
    color: "var(--focus)",
  },
  ".cm-lineNumbers .cm-gutterElement.broken-line": {
    boxShadow: "inset -3px 0 var(--bad)",
    color: "var(--bad)",
  },
  ".hint-place": {
    textDecoration: "underline dotted 1px var(--quiet)",
    textUnderlineOffset: "4px",
  },
  ".broken-place": {
    textDecoration: "underline 3px var(--bad)",
    textDecorationSkipInk: "none",
    textUnderlineOffset: "4px",
  },
});
