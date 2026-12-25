import { Data } from "effect";

/** The name of what a browser call failed with. */
export function nameOf(cause: unknown) {
  return cause instanceof Error || cause instanceof DOMException ? cause.name : "";
}

/**
 * - `quota`: the browser refuses more data.
 * - `blocked`: another tab or a newer version of the app holds the storage.
 * - `gone`: the browser lost or refuses the storage.
 * - `damaged`: the storage lost a part of the document.
 */
export type StorageReason = "quota" | "blocked" | "gone" | "damaged";

export class StorageError extends Data.TaggedError("StorageError")<{
  readonly reason: StorageReason;
}> {}

/** Another tab writes this document. */
export class ReadOnly extends Data.TaggedError("ReadOnly") {}

export class OutOfRange extends Data.TaggedError("OutOfRange") {}

export class NotFound extends Data.TaggedError("NotFound") {}

/** A tab has the document open, or the document that has the chosen file. */
export class InUse extends Data.TaggedError("InUse") {}

/** The writer cannot store its last edits or does not answer, or this document is closed here. */
export class TakeOverRefused extends Data.TaggedError("TakeOverRefused")<{
  readonly reason: StorageReason | "no-answer" | "closed";
}> {}

/**
 * - `not-utf8`: the bytes are not UTF-8 text.
 * - `not-encodable`: the text holds half of a surrogate pair, which UTF-8 cannot hold.
 * - `denied`: the user or the browser refuses access.
 * - `read-only`: the disk refuses a write to the file.
 * - `missing`: the file is no longer there.
 * - `no-answer`: the disk does not answer, for example a network drive. After a save, nobody knows
 *   whether the file has the text.
 * - `changed`: another program wrote the file that the user just chose, so nothing was saved.
 */
export type FileReason =
  | "not-utf8"
  | "not-encodable"
  | "denied"
  | "read-only"
  | "missing"
  | "no-answer"
  | "changed"
  | "failed";

export class FileError extends Data.TaggedError("FileError")<{
  readonly reason: FileReason;
  /** The save dialog emptied the chosen file and the write failed, so the file is empty now. */
  readonly emptied?: boolean;
}> {}

export class Cancelled extends Data.TaggedError("Cancelled") {}

/** The file on disk has a text that this document does not know. */
export class Conflict extends Data.TaggedError("Conflict")<{
  readonly theirs: string;
  readonly theirHash: string;
  /** The time of the file. */
  readonly modified: Date;
}> {}
