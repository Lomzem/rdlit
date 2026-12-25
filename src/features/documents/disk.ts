import { Effect } from "effect";
import { Cancelled, FileError, nameOf, type FileReason } from "./errors.ts";
import { tellEveryone } from "./tabs.ts";

const SUFFIX = ".rdl";
const TYPES = [{ description: "SystemRDL", accept: { "text/plain": [SUFFIX] } }];
const BOM = "\uFEFF";
/** Each part of a file has its own limit, so a slow drive has time for a large file. */
const PART = 256 * 1024;
const READ_LIMIT = 5000;
/** Shorter than the time that another tab waits to take over, because this can hold it up. */
const LOOK_LIMIT = 3000;
/** A write to a network drive can end with the upload of the whole file. */
const WRITE_LIMIT = 30_000;
const REASONS: Readonly<Record<string, FileReason>> = {
  NotAllowedError: "denied",
  SecurityError: "denied",
  NoModificationAllowedError: "read-only",
  NotFoundError: "missing",
  TimeoutError: "no-answer",
};

export interface DiskText {
  readonly content: string;
  readonly bom: boolean;
  readonly hash: string;
}

/** No document, so the one that saved looks at the file too. */
const LATE = "late";

interface Stamp {
  readonly size: number;
  readonly lastModified: number;
}

/** What a look at a file found. */
export interface Found extends DiskText {
  readonly stamp: Stamp;
}

function fileError(cause: unknown) {
  return new FileError({ reason: REASONS[nameOf(cause)] ?? "failed" });
}

function attempt<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: fileError });
}

/**
 * A network drive that went away never answers, and a save waits for it uninterruptibly. The
 * browser cannot cancel the call, so `whenLate` gets an answer that comes after the limit.
 */
function inTime<A>(
  answer: Promise<A>,
  limit = READ_LIMIT,
  whenLate: (answer: A) => unknown = () => undefined,
) {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    late.reject(new DOMException("", "TimeoutError"));
    answer.then(whenLate).catch(() => undefined);
  }, limit);
  return Promise.race([answer, late.promise]).finally(() => clearTimeout(timer));
}

function answered<A>(run: () => Promise<A>, limit?: number, whenLate?: (answer: A) => unknown) {
  return attempt(() => inTime(run(), limit, whenLate));
}

function partsOf({ size }: { readonly size: number }) {
  return Array.from({ length: Math.ceil(size / PART) }, (_, index) => index * PART);
}

async function bytesOf(file: File) {
  const bytes = new Uint8Array(file.size);
  for (const from of partsOf(file)) {
    const part = await inTime(file.slice(from, from + PART).arrayBuffer());
    bytes.set(new Uint8Array(part), from);
  }
  return bytes;
}

function hashOf(bytes: Uint8Array<ArrayBuffer>) {
  return attempt(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
    Effect.map((digest) => new Uint8Array(digest).toHex()),
  );
}

export const encode = Effect.fnUntraced(function* (content: string, bom: boolean) {
  if (!content.isWellFormed()) return yield* new FileError({ reason: "not-encodable" });
  const bytes = new TextEncoder().encode(bom ? BOM + content : content);
  return { bytes, hash: yield* hashOf(bytes) };
});

const decode = Effect.fnUntraced(function* (bytes: Uint8Array<ArrayBuffer>) {
  const text = yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => new FileError({ reason: "not-utf8" }),
  });
  const bom = text.startsWith(BOM);
  const hash = yield* hashOf(bytes);
  return { content: bom ? text.slice(1) : text, bom, hash } satisfies DiskText;
});

export function readText(file: File) {
  return Effect.flatMap(
    attempt(() => bytesOf(file)),
    decode,
  );
}

function stampOf({ size, lastModified }: File): Stamp {
  return { size, lastModified };
}

async function contentsOf(handle: FileSystemFileHandle) {
  const file = await inTime(handle.getFile());
  return { bytes: await bytesOf(file), stamp: stampOf(file) };
}

function found({ bytes, stamp }: Awaited<ReturnType<typeof contentsOf>>) {
  return Effect.map(decode(bytes), (text): Found => ({ ...text, stamp }));
}

export function readHandle(handle: FileSystemFileHandle) {
  return Effect.flatMap(
    attempt(() => contentsOf(handle)),
    found,
  );
}

export function readStamp(handle: FileSystemFileHandle, limit = READ_LIMIT) {
  return Effect.map(
    answered(() => handle.getFile(), limit),
    stampOf,
  );
}

export function isSameStamp(one: Stamp, other: Stamp) {
  return one.size === other.size && one.lastModified === other.lastModified;
}

/** Fails if the file no longer is what a look found. */
export function requireUnchanged(handle: FileSystemFileHandle, { stamp }: Found) {
  return readStamp(handle, LOOK_LIMIT).pipe(
    Effect.filterOrFail(
      (now) => isSameStamp(now, stamp),
      () => new FileError({ reason: "changed" }),
    ),
  );
}

/** Compares the places of the files, which needs no answer of the disk. */
export function isSameFile(handle: FileSystemFileHandle, other: FileSystemFileHandle | undefined) {
  if (other === undefined) return Effect.succeed(false);
  return Effect.orElseSucceed(
    attempt(() => handle.isSameEntry(other)),
    () => false,
  );
}

function requireGranted(state: PermissionState | undefined) {
  if (state === undefined || state === "granted") return Effect.void;
  return Effect.fail(new FileError({ reason: "denied" }));
}

/** What the file holds. It fails if the browser would have to ask the user. */
export function readGranted(handle: FileSystemFileHandle) {
  return answered(async () => handle.queryPermission?.({ mode: "read" })).pipe(
    Effect.flatMap(requireGranted),
    Effect.andThen(readHandle(handle)),
  );
}

/** Asks the user, if the browser has to. Call it from a click or a key press. */
export function requirePermission(handle: FileSystemFileHandle, mode: "read" | "readwrite") {
  return Effect.flatMap(
    attempt(async () => handle.requestPermission?.({ mode })),
    requireGranted,
  );
}

/**
 * Replaces the file unless its stamp differs from `expected`. Returns whether it did. The browser
 * has no atomic compare and replace, so a write by another program during `close` is lost. A
 * `close` that ends after its limit still replaces the file, also over a later save.
 */
export const replaceFile = Effect.fnUntraced(function* (
  handle: FileSystemFileHandle,
  bytes: Uint8Array<ArrayBuffer>,
  expected: Stamp,
  whenLate: () => void = () => undefined,
) {
  const stream = yield* answered(
    () => handle.createWritable(),
    READ_LIMIT,
    (late) => late.abort(),
  );
  const abort = Effect.ignore(answered(() => stream.abort()));
  return yield* Effect.gen(function* () {
    for (const from of partsOf({ size: bytes.length })) {
      const part = bytes.subarray(from, from + PART);
      yield* answered(() => stream.write(part), WRITE_LIMIT);
    }
    if (!isSameStamp(yield* readStamp(handle), expected)) {
      yield* abort;
      return false;
    }
    yield* answered(
      () => stream.close(),
      WRITE_LIMIT,
      () => {
        whenLate();
        Effect.runFork(tellEveryone({ type: "disk", from: LATE }));
      },
    );
    return true;
  }).pipe(Effect.tapError(() => abort));
});

function picked<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => (nameOf(cause) === "AbortError" ? new Cancelled() : fileError(cause)),
  });
}

const pickWithInput = Effect.callback<File, Cancelled>((resume) => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = SUFFIX;
  input.addEventListener("cancel", () => resume(Effect.fail(new Cancelled())));
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    resume(file ? Effect.succeed(file) : Effect.fail(new Cancelled()));
  });
  input.click();
});

/** Asks the user for a file. Call it from a click or a key press. */
export const pick: Effect.Effect<FileSystemFileHandle | File, Cancelled | FileError> = Effect.gen(
  function* () {
    if (!("showOpenFilePicker" in globalThis)) return yield* pickWithInput;
    const [handle] = yield* picked(() => showOpenFilePicker({ types: TYPES }));
    return handle;
  },
);

async function sourceOf(item: DataTransferItem) {
  const file = item.getAsFile();
  const handle = await item.getAsFileSystemHandle?.().catch(() => null);
  return handle instanceof FileSystemFileHandle ? handle : (file ?? undefined);
}

/** The first file that the user dropped. Call it before the end of the event. */
export function dropped(items: DataTransferItemList) {
  const item = Array.from(items).find(({ kind }) => kind === "file");
  return Effect.promise(async () => item && sourceOf(item));
}

export function saveTarget() {
  return "showSaveFilePicker" in globalThis ? "dialog" : "download";
}

/** A handle that the user chose, or nothing where the browser can only download. */
export function pickTarget(suggestedName: string) {
  return saveTarget() === "dialog"
    ? picked(() => showSaveFilePicker({ suggestedName, types: TYPES }))
    : Effect.succeed(undefined);
}

export function download(bytes: Uint8Array<ArrayBuffer>, name: string) {
  return Effect.sync(() => {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  });
}
