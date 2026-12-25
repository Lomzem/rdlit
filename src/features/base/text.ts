import { Effect, Schema } from "effect";
import { NoBase } from "./errors.ts";

const BOM = "\uFEFF";
/** Above about 512 MiB, Chromium decodes to an empty text without an error. */
export const MAX_BYTES = 128 * 2 ** 20;
/** https://github.com/git-lfs/git-lfs/blob/main/docs/spec.md */
const LFS_POINTER = /^version https:\/\/(?:git-lfs|hawser)\.github\.com\/spec\/v1\r?\n/u;

/**
 * How git compares the line ends of the working file with those of the base:
 * - `ignored`: git takes CRLF in the working file as LF.
 * - `compared`: git keeps the line ends, so a different one is a change.
 * - `unsettled`: nothing here tells. For a repository, the git settings of the user decide, and
 *   the browser cannot read them.
 */
export const LineEnds = Schema.Literals(["ignored", "compared", "unsettled"]);
export type LineEnds = typeof LineEnds.Type;

/**
 * What git changes in the text when it writes the working file, so the two differ without an edit:
 * - `encoding`: `working-tree-encoding` names another encoding than UTF-8.
 * - `ident`: git fills in `$Id$`.
 * - `filter`: a program changes the text. Only the settings of the user tell which one, if any.
 */
export const Conversion = Schema.Literals(["encoding", "ident", "filter"]);
export type Conversion = typeof Conversion.Type;

export const Text = Schema.Struct({
  /** The exact text without a byte order mark. */
  text: Schema.String,
  /** The bytes start with a byte order mark. */
  bom: Schema.Boolean,
});

/** An earlier text of the open file. */
export interface Base {
  readonly text: string;
  readonly bom: boolean;
  readonly lineEnds: LineEnds;
}

const withoutBom = Effect.fnUntraced(function* (whole: string) {
  const bom = whole.startsWith(BOM);
  const text = bom ? whole.slice(1) : whole;
  if (LFS_POINTER.test(text)) return yield* new NoBase({ reason: "lfs-pointer" });
  return { text, bom } satisfies typeof Text.Type;
});

export function decode(bytes: BufferSource) {
  return Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => new NoBase({ reason: "not-utf8" }),
  }).pipe(Effect.flatMap(withoutBom));
}

function outsideGit(text: Effect.Effect<typeof Text.Type, NoBase>): Effect.Effect<Base, NoBase> {
  return Effect.map(text, (known) => ({ ...known, lineEnds: "unsettled" }));
}

/** A file that the user picked or dropped. */
export function fromFile(file: File) {
  if (file.size > MAX_BYTES) return Effect.fail(new NoBase({ reason: "too-large" }));
  return Effect.tryPromise({
    try: () => file.arrayBuffer(),
    catch: () => new NoBase({ reason: "failed" }),
  }).pipe(Effect.flatMap(decode), outsideGit);
}

/** Text that the user pasted, for example from `git show HEAD:path`. */
export function fromPaste(text: string) {
  return outsideGit(withoutBom(text));
}
