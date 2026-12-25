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
 * - `linked`: the files or some objects are in another place, as in a worktree, in a submodule, with
 *   `core.worktree`, or in a clone that shares objects.
 * - `sha256`, `reftable`, `unsupported-format`: a format that this module does not read, for example
 *   version 3 of a pack.
 * - `included-settings`: the settings include another file, which can turn a replacement of
 *   `git replace` on or off, and the browser cannot read it.
 * - `grafts`: the file `info/grafts` changes the history. The texts are not affected.
 * - `too-large`: a pack of more than 1 GiB, indexes of more than 256 MiB together, a text or another
 *   object of more than 128 MiB, an object that takes more than 512 MiB of steps to make, or a file
 *   with settings, attributes, or one ref of more than 1 MiB.
 * - `damaged`: a part of the repository does not match its hash or its format.
 * - `missing-object`: the repository lacks an object, for example in a partial clone.
 * - `changed`: the repository changed again and again during the read. Try again.
 * - `unreadable`: the operating system refuses to read a file or a directory there, although the
 *   browser may. Another try gives the same until the user changes that.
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
  "included-settings",
  "grafts",
  "too-large",
  "damaged",
  "missing-object",
  "changed",
  "unreadable",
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
