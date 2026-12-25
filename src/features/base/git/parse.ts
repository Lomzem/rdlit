import { Effect } from "effect";
import { ObjectId } from "../protocol.ts";

const SPACE = 0x20;
const NUL = 0;
const ZERO = 0x30;
const SEVEN = 0x37;
const ID_LENGTH = 20;
const KIND = 0o170000;
const KINDS: Readonly<Record<number, TreeEntry["kind"]>> = {
  0o040000: "directory",
  0o100000: "file",
};

function headerOf(content: Uint8Array) {
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);
  const [header = ""] = text.split("\n\n", 1);
  return header;
}

function idIn(line: string | undefined, field: "tree" | "parent" | "object") {
  const [, id] = new RegExp(`^${field} ([0-9a-f]{40})$`, "u").exec(line ?? "") ?? [];
  return id === undefined ? undefined : ObjectId.make(id);
}

/** Undefined for a commit that git refuses. */
export function parseCommit(content: Uint8Array) {
  const header = headerOf(content);
  const [first, ...lines] = header.split("\n");
  const tree = idIn(first, "tree");
  const parents: ObjectId[] = [];
  for (const line of lines) {
    if (!line.startsWith("parent ")) break;
    const parent = idIn(line, "parent");
    if (!parent) return undefined;
    parents.push(parent);
  }
  const seconds = Number(/^committer .*> (-?\d+)(?: [+-]\d+)?$/mu.exec(header)?.[1] ?? 0);
  return tree && { tree, parents, seconds };
}

/** The object that an annotated tag names, or undefined for a tag that git refuses. */
export function parseTag(content: Uint8Array) {
  return idIn(headerOf(content).split("\n", 1)[0], "object");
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

function entryOf(mode: number, id: ObjectId): TreeEntry {
  const kind = KINDS[mode & KIND] ?? "other";
  const executable = kind === "file" && (mode & 0o100) !== 0;
  return { kind, id, identity: `${mode & KIND} ${executable} ${id}` };
}

function modeIn(digits: Uint8Array) {
  let mode = 0;
  for (const digit of digits) {
    if (digit < ZERO || digit > SEVEN) return undefined;
    mode = mode * 8 + digit - ZERO;
  }
  return digits.length > 0 ? mode : undefined;
}

/** The entry from `start`, or undefined for bytes that git refuses. */
function entryFrom(content: Uint8Array, start: number) {
  const space = content.indexOf(SPACE, start);
  const end = content.indexOf(NUL, start);
  const next = end + 1 + ID_LENGTH;
  if (space === -1 || end <= space + 1 || next > content.length) return undefined;
  const mode = modeIn(content.subarray(start, space));
  if (mode === undefined) return undefined;
  return {
    mode,
    name: content.subarray(space + 1, end),
    id: content.subarray(end + 1, next),
    next,
  };
}

/** Like git, which stops at the first entry that comes after the wanted name. */
function orderOf(wanted: Uint8Array, name: Uint8Array) {
  if (name.length > wanted.length) return 1;
  const other = name.findIndex((byte, index) => byte !== wanted[index]);
  if (other === -1) return wanted.length - name.length;
  return (wanted[other] ?? 0) - (name[other] ?? 0);
}

/**
 * Looks for the entry with this name. Undefined for a tree that git refuses.
 * https://git-scm.com/book/en/v2/Git-Internals-Git-Objects#_tree_objects
 */
export function findInTree(content: Uint8Array, name: string) {
  const wanted = new TextEncoder().encode(name);
  let found: TreeEntry | undefined;
  let order = 1;
  for (let start = 0; start < content.length;) {
    const next = entryFrom(content, start);
    if (!next) return undefined;
    if (order > 0) order = orderOf(wanted, next.name);
    if (order === 0) found ??= entryOf(next.mode, ObjectId.make(next.id.toHex()));
    start = next.next;
  }
  return { entry: found };
}
