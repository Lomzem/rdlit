import { Effect, Result, type Scope } from "effect";
import * as Disk from "./disk.ts";
import {
  Conflict,
  FileError,
  InUse,
  type FileReason,
  type ReadOnly,
  type StorageError,
} from "./errors.ts";
import { edit, positionOf } from "./history.ts";
import { isEdited, type DocumentId, type FileState, type Version } from "./journal.ts";
import type { Keeper } from "./keeper.ts";
import { contentOf, difference, textOf } from "./text.ts";

const NOWHERE = -1;

type Captured = Omit<Version, "hash">;

export function capture({ loaded: { history } }: Pick<Keeper, "loaded">): Captured {
  return { position: positionOf(history), text: history.text };
}

/** A document with the same text has no edits since this version. */
function versionOnDisk(
  { content, hash }: Pick<Disk.DiskText, "content" | "hash">,
  mine: Captured,
): Version {
  if (contentOf(mine.text) === content) return { ...mine, hash };
  return { hash, position: NOWHERE, text: textOf(content) };
}

function conflictOf({ content, hash, stamp }: Disk.Found) {
  return new Conflict({
    theirs: content,
    theirHash: hash,
    modified: new Date(stamp.lastModified),
  });
}

/** The version with the hash of the disk, if only a byte order mark can differ. */
function matching(version: Version | undefined, { content, hash }: Disk.DiskText) {
  if (version === undefined) return undefined;
  const same = version.hash === hash || contentOf(version.text) === content;
  return same ? { ...version, hash } : undefined;
}

/**
 * The version on disk, if the document knows it. A crash can leave either version of a save on
 * disk, and the first read tells which. An empty file has no text to lose, so the text of the
 * document only counts as unsaved then.
 */
function recognize(keeper: Keeper, disk: Disk.Found) {
  const { late } = keeper;
  const { base, writing, gone } = keeper.loaded.file;
  keeper.unread = undefined;
  if (writing || late || gone) {
    const written = matching(writing, disk) ?? matching(late, disk);
    keeper.late = undefined;
    keeper.changeFile({ base: written ?? base, writing: undefined, gone: undefined });
  }
  const { history, file } = keeper.loaded;
  const isEmpty = disk.content === "";
  const empty = isEmpty ? versionOnDisk(disk, capture(keeper)) : undefined;
  const known = matching(file.base, disk) ?? empty;
  const isKnown = known !== undefined || disk.content === contentOf(history.text);
  keeper.conflict = isKnown ? undefined : conflictOf(disk);
  return { known, bom: disk.bom || (isEmpty && file.bom) };
}

/** Takes a version that another program wrote, unless the text has edits that it has not. */
export function adopt(keeper: Keeper, disk: Disk.Found) {
  const { known, bom } = recognize(keeper, disk);
  const { history, file } = keeper.loaded;
  if (known) {
    if (known.hash !== file.base?.hash) keeper.changeFile({ bom, base: known });
    return;
  }
  if (isEdited(keeper.loaded) && disk.content !== contentOf(history.text)) return;
  const move = edit(history, difference(contentOf(history.text), disk.content), undefined);
  if (move) keeper.record(move);
  keeper.changeFile({ bom, base: { ...capture(keeper), hash: disk.hash } });
  keeper.conflict = undefined;
}

/** Nobody knows what the file holds. One that is gone holds nothing. */
export function giveUp(keeper: Keeper, reason: FileReason) {
  keeper.unread = reason;
  if (reason !== "missing" || keeper.loaded.file.gone) return;
  keeper.conflict = undefined;
  keeper.changeFile({ gone: true });
}

/**
 * The user saw the version of the conflict, or without one the last known version. If the text is
 * the same now, it has no edits.
 */
export function settle(keeper: Keeper, mine: Captured, conflict: Conflict | undefined) {
  const { base } = keeper.loaded.file;
  const last = base && { theirs: contentOf(base.text), theirHash: base.hash };
  const seen = conflict ?? last;
  if (!seen) return;
  keeper.changeFile({ base: versionOnDisk({ content: seen.theirs, hash: seen.theirHash }, mine) });
  // The next look can have found another version meanwhile.
  if (keeper.conflict?.theirHash === seen.theirHash) keeper.conflict = undefined;
}

/**
 * Stores the intention first, so that a reopened document knows the file after a crash. After a
 * write without an answer, only the next look at the file tells which version it holds. `replace`
 * gets whether storage answered.
 */
function write(
  keeper: Keeper,
  intention: Partial<FileState>,
  replace: (isAnswered: boolean) => Effect.Effect<boolean, FileError>,
) {
  const { bom, base, writing } = keeper.loaded.file;
  const forget = Effect.sync(() => keeper.changeFile({ bom, base, writing }));
  keeper.changeFile(intention);
  return Effect.isSuccess(keeper.store()).pipe(
    Effect.flatMap(replace),
    Effect.tap((done) => (done ? Effect.void : forget)),
    Effect.tapError(({ reason }) => (reason === "no-answer" ? Effect.void : forget)),
  );
}

/** Returns false if the file changed in the meantime, or if another document can have it now. */
const replaceOnce = Effect.fnUntraced(function* (
  keeper: Keeper,
  handle: FileSystemFileHandle,
  { mine, disk }: { readonly mine: Captured; readonly disk: Disk.Found },
) {
  const wasSure = keeper.isSure;
  const { known, bom } = recognize(keeper, disk);
  if (!known && !isEdited(keeper.loaded)) {
    adopt(keeper, disk);
    return true;
  }
  const text = contentOf(mine.text);
  if (disk.content === text) {
    const { base: before } = keeper.loaded.file;
    if (before?.hash !== disk.hash || before.position !== mine.position) {
      keeper.changeFile({ bom: disk.bom, base: { ...mine, hash: disk.hash } });
    }
    keeper.conflict = undefined;
    return true;
  }
  if (!known) return yield* conflictOf(disk);
  const { bytes, hash } = yield* Disk.encode(text, bom);
  const next = { ...mine, hash };
  const replace = (isAnswered: boolean) =>
    isAnswered && wasSure && !keeper.isSure
      ? Effect.succeed(false)
      : Disk.replaceFile(handle, bytes, disk.stamp, () => {
          keeper.late = next;
        });
  if (!(yield* write(keeper, { bom, base: known, writing: next }, replace))) return false;
  keeper.touch();
  keeper.changeFile({ bom, base: next, writing: undefined });
  keeper.conflict = undefined;
  return true;
}, Effect.uninterruptible);

/**
 * Asks who has the file as late as possible, because storage can come back while the disk answers.
 * An answer can bring another writer or take the file away, and then nothing read before counts.
 */
export const replaceOwn = Effect.fnUntraced(function* (
  writer: Effect.Effect<Keeper, ReadOnly>,
  identify: Effect.Effect<void, StorageError>,
) {
  let keeper = yield* writer;
  let mine = capture(keeper);
  const attempt = Effect.gen(function* () {
    const { handle } = keeper.loaded.file;
    if (!handle) return yield* new InUse();
    const disk = yield* Disk.readHandle(handle);
    if (!keeper.isSure) yield* Effect.ignore(Effect.andThen(keeper.store(), identify));
    const isSame = (yield* writer) === keeper && keeper.loaded.file.handle === handle;
    return isSame && (yield* replaceOnce(keeper, handle, { mine, disk }));
  });
  while (!(yield* attempt)) {
    const now = yield* writer;
    if (now !== keeper) mine = capture(now);
    keeper = now;
  }
  return "written" as const;
});

/** The choice covers what the file holds now, but no later version. */
export const choose = Effect.fnUntraced(function* (
  handle: FileSystemFileHandle,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const read = yield* Effect.result(Disk.readStamp(handle));
  // The save dialog of Chromium empties the file before the page gets it.
  const isEmpty = Result.isFailure(read) || read.success.size === 0;
  const replace = Effect.fromResult(read).pipe(
    Effect.flatMap((stamp) => Disk.replaceFile(handle, bytes, stamp)),
    Effect.mapError(({ reason }) => new FileError({ reason, emptied: isEmpty })),
    Effect.filterOrFail(Boolean, () => new FileError({ reason: "changed" })),
  );
  return { handle, isEmpty, replace };
});

export const replaceChosen = Effect.fnUntraced(
  function* (
    keeper: Keeper,
    next: Version,
    { handle, isEmpty, replace }: Effect.Success<ReturnType<typeof choose>>,
    claim: Effect.Effect<readonly DocumentId[], StorageError | InUse, Scope.Scope>,
  ) {
    // Until storage knows the new owner, no other tab may look for the document of this file.
    const displaced = yield* claim.pipe(
      Effect.catchTag("StorageError", () => Effect.succeed(undefined)),
    );
    if (isEmpty && (yield* Disk.isSameFile(handle, keeper.loaded.file.handle))) {
      const { hash } = yield* Disk.encode("", false);
      keeper.changeFile({ base: versionOnDisk({ content: "", hash }, next) });
    }
    yield* write(keeper, { writing: next }, () => replace);
    keeper.touch();
    const file = { name: handle.name, handle, base: next, writing: undefined, gone: undefined };
    yield* keeper.moveTo(file, displaced);
    return "written" as const;
  },
  Effect.uninterruptible,
  Effect.scoped,
);
