import { Effect } from "effect";
import * as Disk from "./disk.ts";
import { Conflict, FileError, InUse } from "./errors.ts";
import { edit, positionOf } from "./history.ts";
import type { FileState, Version } from "./journal.ts";
import type { Keeper } from "./keeper.ts";
import { contentOf, difference, textOf } from "./text.ts";

const NOWHERE = -1;

/** The text and the place in the history that a save writes. */
type Captured = Omit<Version, "hash">;

export function capture({ loaded: { history } }: Pick<Keeper, "loaded">): Captured {
  return { position: positionOf(history), text: history.text };
}

function versionOnDisk({ content, hash }: Pick<Disk.DiskText, "content" | "hash">): Version {
  return { hash, position: NOWHERE, text: textOf(content) };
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
function recognize(keeper: Keeper, disk: Disk.DiskText) {
  const { base, writing } = keeper.loaded.file;
  if (writing) keeper.changeFile({ base: matching(writing, disk) ?? base, writing: undefined });
  const { history, file } = keeper.loaded;
  const isEmpty = disk.content === "";
  const known = matching(file.base, disk) ?? (isEmpty ? versionOnDisk(disk) : undefined);
  keeper.diskChanged = !known && disk.content !== contentOf(history.text);
  return { known, bom: disk.bom || (isEmpty && file.bom) };
}

/** Takes a version that another program wrote, unless the text has edits. */
export function adopt(keeper: Keeper, disk: Disk.DiskText) {
  const { known, bom } = recognize(keeper, disk);
  const { history, file } = keeper.loaded;
  if (known) {
    if (known.hash !== file.base?.hash) keeper.changeFile({ bom, base: known });
    return;
  }
  if (positionOf(history) !== (file.base?.position ?? 0)) return;
  const move = edit(history, difference(contentOf(history.text), disk.content), undefined);
  if (move) keeper.record(move);
  keeper.changeFile({ bom, base: { ...capture(keeper), hash: disk.hash } });
  keeper.diskChanged = false;
}

/** Stores the intention first, so that a reopened document knows the file after a crash. */
function write(
  keeper: Keeper,
  intention: Partial<FileState>,
  replace: Effect.Effect<boolean, FileError>,
) {
  const { bom, base, writing } = keeper.loaded.file;
  const forget = Effect.sync(() => keeper.changeFile({ bom, base, writing }));
  keeper.changeFile(intention);
  return Effect.suspend(() => (keeper.isLoose ? Effect.void : keeper.flush)).pipe(
    Effect.ignore,
    Effect.andThen(replace),
    Effect.tap((done) => (done ? Effect.void : forget)),
    Effect.onError(() => forget),
  );
}

/** Returns false if the file changed in the meantime. */
const replaceOnce = Effect.fnUntraced(function* (
  keeper: Keeper,
  handle: FileSystemFileHandle,
  mine: Captured,
  accepted: Conflict | undefined,
) {
  const disk = yield* Disk.readHandle(handle);
  const { known, bom } = recognize(keeper, disk);
  const text = contentOf(mine.text);
  if (disk.content === text) {
    const { base: before } = keeper.loaded.file;
    if (before?.hash !== disk.hash || before.position !== mine.position) {
      keeper.changeFile({ bom: disk.bom, base: { ...mine, hash: disk.hash } });
    }
    return true;
  }
  const base = known ?? (accepted?.theirHash === disk.hash ? versionOnDisk(disk) : undefined);
  if (!base) {
    return yield* new Conflict({ mine: text, theirs: disk.content, theirHash: disk.hash });
  }
  keeper.touch();
  const { bytes, hash } = yield* Disk.encode(text, bom);
  const next = { ...mine, hash };
  const replace = Disk.replaceFile(handle, bytes, disk.stamp);
  if (!(yield* write(keeper, { bom, base, writing: next }, replace))) return false;
  keeper.changeFile({ bom, base: next, writing: undefined });
  keeper.diskChanged = false;
  return true;
}, Effect.uninterruptible);

export const replaceOwn = Effect.fnUntraced(function* (
  keeper: Keeper,
  accepted: Conflict | undefined,
) {
  const { handle } = keeper.loaded.file;
  if (!handle) return yield* new InUse();
  const mine = capture(keeper);
  while (!(yield* replaceOnce(keeper, handle, mine, accepted)));
  return "written" as const;
});

/** What a save writes to the file that the user chose. */
export interface Chosen {
  readonly handle: FileSystemFileHandle;
  readonly next: Version;
  /** The save dialog of Chromium empties the file before the page gets it. */
  readonly isEmpty: boolean;
  /** The choice covers what the file held then, but no later version. */
  readonly replace: Effect.Effect<boolean, FileError>;
}

export const choose = Effect.fnUntraced(function* (
  handle: FileSystemFileHandle,
  next: Version,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const stamp = yield* Disk.readStamp(handle);
  const isEmpty = stamp.size === 0;
  const replace = Disk.replaceFile(handle, bytes, stamp).pipe(
    Effect.mapError(({ reason }) => new FileError({ reason, emptied: isEmpty })),
    Effect.filterOrFail(Boolean, () => new FileError({ reason: "changed" })),
  );
  return { handle, next, isEmpty, replace } satisfies Chosen;
});

/** Writes the chosen file, which becomes the file of the document. */
export const replaceChosen = Effect.fnUntraced(function* (
  keeper: Keeper,
  { handle, next, isEmpty, replace }: Chosen,
) {
  keeper.touch();
  if (isEmpty && (yield* Disk.isSameFile(handle, keeper.loaded.file.handle))) {
    const { hash } = yield* Disk.encode("", false);
    keeper.changeFile({ base: versionOnDisk({ content: "", hash }) });
  }
  // Until storage knows the new owner, no other tab may look for the document of this file.
  yield* Effect.scoped(
    Effect.gen(function* () {
      const claim = yield* keeper.claim(handle);
      const release = Effect.sync(() => claim?.release());
      yield* write(keeper, { writing: next }, replace).pipe(Effect.onError(() => release));
      keeper.moveTo({ name: handle.name, handle, base: next, writing: undefined }, claim);
      keeper.diskChanged = false;
      if (claim) yield* Effect.ignore(keeper.flush);
    }),
  );
  yield* Effect.ignore(keeper.flush);
  return "written" as const;
}, Effect.uninterruptible);
