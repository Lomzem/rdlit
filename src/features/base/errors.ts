import { Data, Schema } from "effect";

/**
 * Access:
 * - `permission-prompt`: the browser asks again. Call `allow` in a click.
 * - `permission-denied`: the user or the browser refuses to read the folder.
 * - `unsupported-browser`: the browser cannot open a folder.
 * - `folder-missing`: the folder is no longer there.
 * - `file-outside`: the open file is not in the folder.
 *
 * Repository:
 * - `no-repository`: no directory from the file up to the folder holds a repository.
 * - `linked`: a worktree or a submodule, whose objects are outside the folder.
 * - `sha256`, `reftable`, `unsupported-format`: a format that this module does not read.
 * - `too-large`: a pack of more than 1 GiB.
 * - `damaged`: a part of the repository does not match its hash or its format.
 * - `missing-object`: the repository lacks an object, for example in a partial clone.
 * - `changed`: the repository changed again and again during the read. Try again.
 *
 * Version:
 * - `no-commits`: the branch of `HEAD` has no commit yet.
 * - `unknown-version`: no such branch, tag, or commit.
 * - `ambiguous-version`: the short hash fits more than one commit.
 * - `not-in-version`: the version does not have the file.
 * - `not-a-file`: the version has a directory, a link, or a submodule there.
 * - `lfs-pointer`: git holds a pointer, and Git LFS holds the text.
 * - `not-utf8`: the bytes are not UTF-8 text.
 *
 * `failed`: the browser or the Worker failed. Nothing is known about the repository.
 */
export const Reason = Schema.Literals([
  "permission-prompt",
  "permission-denied",
  "unsupported-browser",
  "folder-missing",
  "file-outside",
  "no-repository",
  "linked",
  "sha256",
  "reftable",
  "unsupported-format",
  "too-large",
  "damaged",
  "missing-object",
  "changed",
  "no-commits",
  "unknown-version",
  "ambiguous-version",
  "not-in-version",
  "not-a-file",
  "lfs-pointer",
  "not-utf8",
  "failed",
]);
export type Reason = typeof Reason.Type;

/** There is no text for this reason. A file or a paste can still give one. */
export class NoBase extends Data.TaggedError("NoBase")<{ readonly reason: Reason }> {}

/** The user closed the dialog. */
export class Cancelled extends Data.TaggedError("Cancelled") {}
