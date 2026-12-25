import { NoBase, type Reason } from "../errors.ts";

const ATTEMPTS = 6;

const REASONS: Readonly<Record<string, Reason>> = {
  NotAllowedError: "permission-denied",
  // Chromium gives these when the operating system refuses.
  NotReadableError: "unreadable",
  NoModificationAllowedError: "unreadable",
  InvalidStateError: "unreadable",
};

function nameOf(cause: unknown) {
  return cause instanceof Error || cause instanceof DOMException ? cause.name : "";
}

/** What a failed file operation says about the repository. */
export function noBaseOf(cause: unknown, others: Readonly<Record<string, Reason>>, rest: Reason) {
  if (cause instanceof NoBase) return cause;
  const name = nameOf(cause);
  return new NoBase({ reason: REASONS[name] ?? others[name] ?? rest });
}

/** Nothing is there, or something of another kind, or no file can have this name. */
export function isMissing(cause: unknown) {
  return /^(?:NotFound|TypeMismatch|Type)Error$/u.test(nameOf(cause));
}

export function orMissing(cause: unknown) {
  return isMissing(cause) ? undefined : Promise.reject(cause);
}

/**
 * Finds or opens something that git can delete. Chromium looks whether it is there, and then for its
 * kind, size and time. If it goes away between the two, the error tells of an invalid state, and
 * only another look says "not found".
 */
export function lookUp<A>(look: () => Promise<A>) {
  return look().catch((cause: unknown) =>
    nameOf(cause) === "InvalidStateError" ? look() : Promise.reject(cause),
  );
}

export function refuse(reason: Reason): Promise<never> {
  return Promise.reject(new NoBase({ reason }));
}

/** Chromium also says "not found" in a directory that it cannot read. Only a look into it tells. */
export async function checkAccess(directory: FileSystemDirectoryHandle) {
  await directory.keys().next();
}

export function stateOf({ size, lastModified }: File) {
  return `${size} ${lastModified}`;
}

export async function contentOf(file: File, limit: number) {
  return file.size > limit ? refuse("too-large") : new Uint8Array(await file.arrayBuffer());
}

/** Git replaces files while we read. The browser then refuses the old file, so it reads again. */
export async function contentAt(directory: FileSystemDirectoryHandle, name: string, limit: number) {
  const states = new Set<string>();
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const handle = await lookUp(() => directory.getFileHandle(name));
    const file = await lookUp(() => handle.getFile());
    const content = await contentOf(file, limit).catch((cause: unknown) => {
      const replaced = isMissing(cause) || nameOf(cause) === "NotReadableError";
      return replaced ? undefined : Promise.reject(cause);
    });
    if (content) return content;
    states.add(stateOf(file));
  }
  return refuse(states.size === 1 ? "unreadable" : "changed");
}

export async function sha1(content: BufferSource) {
  return new Uint8Array(await crypto.subtle.digest("SHA-1", content)).toHex();
}
