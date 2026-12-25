import { Effect } from "effect";
import { ObjectId } from "../protocol.ts";

const SPACE = 0x20;
const NUL = 0;
const ID_LENGTH = 20;

function headerOf(content: Uint8Array) {
  const [header = ""] = new TextDecoder().decode(content).split("\n\n", 1);
  return header;
}

function idsIn(header: string, field: "tree" | "parent" | "object") {
  return Array.from(header.matchAll(new RegExp(`^${field} ([0-9a-f]{40})$`, "gmu")), ([, id]) =>
    ObjectId.make(id ?? ""),
  );
}

export function parseCommit(content: Uint8Array) {
  const header = headerOf(content);
  const [tree] = idsIn(header, "tree");
  const seconds = Number(/^committer .*> (-?\d+)(?: [+-]\d+)?$/mu.exec(header)?.[1] ?? 0);
  return { tree, parents: idsIn(header, "parent"), seconds };
}

/** The object that an annotated tag names. */
export function parseTag(content: Uint8Array) {
  return idsIn(headerOf(content), "object")[0];
}

export function messageOf(content: Uint8Array) {
  const encoding = /^encoding (.+)$/mu.exec(headerOf(content))?.[1] ?? "utf-8";
  return Effect.try(() => new TextDecoder(encoding)).pipe(
    Effect.orElseSucceed(() => new TextDecoder()),
    Effect.map((decoder) => decoder.decode(content).split("\n\n").slice(1).join("\n\n").trim()),
  );
}

export interface TreeEntry {
  readonly kind: "file" | "directory" | "other";
  readonly id: ObjectId;
  /** Two entries with the same identity are the same to `git log`. */
  readonly identity: string;
}

function entryOf(mode: string, id: ObjectId): TreeEntry {
  if (mode === "40000") return { kind: "directory", id, identity: id };
  if (!mode.startsWith("100")) return { kind: "other", id, identity: `${mode} ${id}` };
  const executable = (Number.parseInt(mode, 8) & 0o100) !== 0;
  return { kind: "file", id, identity: `${executable ? "executable" : "file"} ${id}` };
}

/** https://git-scm.com/book/en/v2/Git-Internals-Git-Objects#_tree_objects */
export function findInTree(content: Uint8Array, name: string): TreeEntry | undefined {
  const wanted = new TextEncoder().encode(name);
  for (let start = 0; start < content.length;) {
    const space = content.indexOf(SPACE, start);
    const end = content.indexOf(NUL, space);
    const next = end + 1 + ID_LENGTH;
    const found = content.subarray(space + 1, end);
    if (found.length === wanted.length && found.every((byte, index) => byte === wanted[index])) {
      const mode = new TextDecoder().decode(content.subarray(start, space));
      return entryOf(mode, ObjectId.make(content.subarray(end + 1, next).toHex()));
    }
    start = next;
  }
  return undefined;
}
