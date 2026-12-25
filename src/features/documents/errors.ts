import { Data } from "effect";

/**
 * - `quota`: the browser refuses more data.
 * - `blocked`: another tab or a newer version of the app holds the storage.
 * - `gone`: the browser lost or refuses the storage.
 */
export type StorageReason = "quota" | "blocked" | "gone";

export class StorageError extends Data.TaggedError("StorageError")<{
  readonly reason: StorageReason;
}> {}

/** Another tab writes this document. */
export class ReadOnly extends Data.TaggedError("ReadOnly") {}

export class OutOfRange extends Data.TaggedError("OutOfRange") {}

export class NotFound extends Data.TaggedError("NotFound") {}

export class InUse extends Data.TaggedError("InUse") {}

/** The writer keeps the document: it cannot store its last edits, or it does not answer. */
export class TakeOverRefused extends Data.TaggedError("TakeOverRefused")<{
  readonly reason: StorageReason | "no-answer";
}> {}

/**
 * - `not-utf8`: the bytes are not UTF-8 text.
 * - `not-encodable`: the text holds half of a surrogate pair, which UTF-8 cannot hold.
 * - `denied`: the user or the browser refuses access.
 * - `missing`: the file is no longer there.
 * - `changed`: another program wrote the file that the user just chose, so nothing was saved.
 */
export type FileReason = "not-utf8" | "not-encodable" | "denied" | "missing" | "changed" | "failed";

export class FileError extends Data.TaggedError("FileError")<{ readonly reason: FileReason }> {}

export class Cancelled extends Data.TaggedError("Cancelled") {}

/** The file on disk changed outside this document. */
export class Conflict extends Data.TaggedError("Conflict")<{
  readonly mine: string;
  readonly theirs: string;
  readonly theirHash: string;
}> {}
