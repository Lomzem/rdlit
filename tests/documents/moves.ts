import { Schema } from "effect";

const Tab = Schema.Struct({
  mode: Schema.Literals(["closed", "read", "taking", "write", "hand", "closing", "ended"]),
  opening: Schema.Boolean,
  shown: Schema.Literals(["saved", "saving", "unsaved"]),
  queue: Schema.Array(Schema.Unknown),
  history: Schema.Struct({
    text: Schema.Array(Schema.Number),
    revision: Schema.Number,
    undo: Schema.Array(Schema.Unknown),
    redo: Schema.Array(Schema.Unknown),
  }),
});
export const JournalState = Schema.Struct({
  step: Schema.Tuple([Schema.String, Schema.String]),
  tab: Schema.Struct({ a: Tab, b: Tab }),
  waiting: Schema.Array(Schema.String),
  used: Schema.Struct({ entries: Schema.Number }),
});
export const DiskState = Schema.Struct({
  step: Schema.Tuple([Schema.String, Schema.Number]),
  files: Schema.Array(Schema.Struct({ text: Schema.Number })),
  memory: Schema.Struct({ file: Schema.Number, text: Schema.Number, base: Schema.Number }),
  save: Schema.Struct({
    at: Schema.Literals(["idle", "chosen", "ready", "written", "reading"]),
    seen: Schema.Number,
    outcome: Schema.Literals([
      "none",
      "written",
      "copied",
      "conflict",
      "changed",
      "inuse",
      "denied",
    ]),
  }),
  used: Schema.Struct({ texts: Schema.Number }),
});

export function journalStep({
  step: [action, name],
  tab,
  waiting,
  used,
}: typeof JournalState.Type) {
  const expected = { a: expectedView(tab.a), b: expectedView(tab.b) };
  return { action, name, entry: used.entries, waiting, expected };
}
export type JournalStep = ReturnType<typeof journalStep>;

function expectedView({ mode, opening, shown, queue, history }: typeof Tab.Type) {
  if (mode === "closed" || opening) return undefined;
  const writes = mode === "write";
  return {
    access: writes ? "write" : "read",
    storage: shown,
    storedRevision: history.revision - queue.length,
    text: history.text.join(","),
    canUndo: writes && history.undo.length > 0,
    canRedo: writes && history.redo.length > 0,
  };
}

const EMPTY = -2;

/** Texts are "T0", "T1" and so on, so that every file with a text has the same size. */
function nameOf(text: number) {
  return text === EMPTY ? "" : `T${text}`;
}

export function diskStep({
  step: [action, file],
  files,
  memory,
  save,
  used,
}: typeof DiskState.Type) {
  const expected = {
    text: nameOf(memory.text),
    base: nameOf(memory.base),
    edited: memory.text !== memory.base,
    file: memory.file,
    files: files.map((held) => nameOf(held.text)),
  };
  const outcome = {
    none: "none",
    written: "written",
    copied: "copied",
    conflict: `Conflict T${save.seen}`,
    changed: "FileError:changed",
    denied: "FileError:denied",
    inuse: "InUse",
  }[save.outcome];
  return { action, file, newest: `T${used.texts}`, at: save.at, outcome, expected };
}
export type DiskStep = ReturnType<typeof diskStep>;

export interface Move<Step> {
  readonly first: Step;
  readonly prompt: readonly Step[];
  readonly last: Step;
}

/** The module takes these steps by itself, right after the step that enables them. */
const PROMPT = new Set(
  ["Begin", "Hear", "Release", "End", "Grant", "Own", "Follow"].concat("Flush", "Read", "Take"),
);

export function movesOf<Step extends { readonly action: string }>(steps: readonly Step[]) {
  const moves: Move<Step>[] = [];
  for (const step of steps) {
    const move = moves.at(-1);
    if (move && PROMPT.has(step.action)) {
      moves[moves.length - 1] = { ...move, prompt: [...move.prompt, step], last: step };
    } else {
      moves.push({ first: step, prompt: [], last: step });
    }
  }
  // The depth limit can cut the last move.
  return moves.slice(0, -1);
}
