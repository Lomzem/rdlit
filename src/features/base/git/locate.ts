import { Effect } from "effect";
import { NoBase, type Reason } from "../errors.ts";
import { nameOf } from "./files.ts";

export interface Location {
  readonly git: FileSystemDirectoryHandle;
  /** The directories from the root of the repository to the one with the file. */
  readonly directories: readonly [FileSystemDirectoryHandle, ...FileSystemDirectoryHandle[]];
  /** From the root of the repository to the file. */
  readonly path: readonly string[];
}

const REASONS: Readonly<Record<string, Reason>> = {
  NotFoundError: "folder-missing",
  NotAllowedError: "permission-denied",
};

function noBaseOf(cause: unknown) {
  return new NoBase({ reason: REASONS[nameOf(cause)] ?? "failed" });
}

async function gitOf(directory: FileSystemDirectoryHandle) {
  const git = await directory.getDirectoryHandle(".git");
  // Git also passes over a `.git` directory without these.
  await Promise.all([git.getFileHandle("HEAD"), git.getDirectoryHandle("objects")]);
  return git;
}

function lookIn(directory: FileSystemDirectoryHandle) {
  return Effect.tryPromise({ try: () => gitOf(directory), catch: (cause) => cause }).pipe(
    Effect.catch((cause) => {
      const name = nameOf(cause);
      if (name === "NotFoundError") return Effect.undefined;
      // `.git` is a file that points to a directory elsewhere.
      if (name === "TypeMismatchError") return Effect.fail(new NoBase({ reason: "linked" }));
      return Effect.fail(noBaseOf(cause));
    }),
  );
}

async function directoriesTo(folder: FileSystemDirectoryHandle, names: readonly string[]) {
  const all = [folder];
  for (const name of names) all.push(await (all.at(-1) ?? folder).getDirectoryHandle(name));
  // A deleted folder still has a handle, and only a look into it tells.
  await folder.keys().next();
  return all;
}

/** Finds the innermost repository around the file, as git does. */
export const locate = Effect.fnUntraced(function* (
  folder: FileSystemDirectoryHandle,
  file: FileSystemFileHandle,
) {
  const names = yield* Effect.tryPromise({ try: () => folder.resolve(file), catch: noBaseOf });
  if (names === null) return yield* new NoBase({ reason: "file-outside" });
  const all = yield* Effect.tryPromise({
    try: () => directoriesTo(folder, names.slice(0, -1)),
    catch: noBaseOf,
  });
  for (let depth = all.length - 1; depth >= 0; depth -= 1) {
    const [root, ...inner] = all.slice(depth);
    if (root === undefined) break;
    const git = yield* lookIn(root);
    if (!git) continue;
    return { git, directories: [root, ...inner], path: names.slice(depth) } satisfies Location;
  }
  return yield* new NoBase({ reason: "no-repository" });
});
