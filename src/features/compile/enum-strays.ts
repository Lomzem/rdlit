import type { EnumDefinition, Instance, PropertyValue, RegisterMap } from "@lomzem/rdl";
import type { EnumContent, MapEdit } from "./edits.ts";
import { known } from "./instances.ts";

type EnumEdit = Extract<MapEdit, { kind: "enum" }>;

function hasContent(one: EnumDefinition | undefined, content: EnumContent | undefined) {
  if (!one || !content) return one === content;
  const members = new Map(one.members.map(({ name, value }) => [name, value]));
  return (
    one.name === content.name &&
    members.size === content.members.length &&
    content.members.every(({ name, value }) => members.get(name) === value)
  );
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isSame(one: unknown, other: unknown): boolean {
  if (one === other) return true;
  if (!isObject(one) || !isObject(other)) return false;
  const keys = new Set([...Object.keys(one), ...Object.keys(other)]);
  return [...keys].every((key) => isSame(one[key], other[key]));
}

/** What a change of an enum can do to an instance, or `undefined` if it did only what is told. */
class Comparing {
  readonly #edit: EnumEdit;
  readonly #uses: Set<string>;
  readonly #resets: Set<string>;

  constructor(edit: EnumEdit) {
    this.#edit = edit;
    this.#uses = new Set(edit.told.uses);
    this.#resets = new Set(edit.told.resets);
  }

  /** What the page told and the edit did not do. */
  get missing() {
    return [...this.#uses, ...this.#resets][0];
  }

  /** A value of the enum itself keeps its meaning if only its name changes. */
  #renamed(value: unknown): unknown {
    const { from, to } = this.#edit;
    if (!isObject(value) || value["kind"] !== "enum" || value["enumName"] !== from?.name) {
      return value;
    }
    const member = to.members.find(({ was }) => was === value["memberName"]);
    return member ? { ...value, enumName: to.name, memberName: member.name } : value;
  }

  #isSame(one: PropertyValue | undefined, other: PropertyValue | undefined) {
    if (one?.state === "known" && other?.state === "known") {
      return isSame({ ...one, value: this.#renamed(one.value) }, other) || isSame(one, other);
    }
    return isSame(one, other);
  }

  /** The name of another enum with other names or values. */
  #enumIn(one: Instance, other: Instance) {
    const { from, to } = this.#edit;
    const isOwn = (old: EnumDefinition) =>
      hasContent(old, from) && hasContent(other.enums[to.name], to);
    return Object.values(one.enums).find((old) => {
      const now = other.enums[old.name];
      return now !== undefined && !isSame(old, now) && !isOwn(old);
    })?.name;
  }

  #encodeIn(one: Instance, other: Instance, path: string) {
    const [old, now] = [known(one, "encode"), known(other, "encode")];
    if (isSame(old, now)) return undefined;
    const { from, to } = this.#edit;
    const isNow = now?.kind === "enumType" && hasContent(now, to);
    const isOld = !from || (old?.kind === "enumType" && hasContent(old, from));
    return isNow && isOld && this.#uses.delete(path) ? undefined : `Also changes ${one.name}`;
  }

  #resetIn(one: Instance, other: Instance, path: string) {
    if (this.#isSame(one.properties["reset"], other.properties["reset"])) return undefined;
    return this.#resets.delete(path) ? undefined : `Also resets ${one.name}`;
  }

  strayIn(one: Instance, other: Instance): string | undefined {
    if (one === other) return undefined;
    if (one.kind !== other.kind || one.name !== other.name) return `Also changes ${one.name}`;
    // The library starts a path with the file's own map.
    const path = one.path.slice(one.path.indexOf(".") + 1);
    const enumeration = this.#enumIn(one, other);
    if (enumeration !== undefined) return `Also changes ${enumeration}`;
    const value = this.#encodeIn(one, other, path) ?? this.#resetIn(one, other, path);
    if (value !== undefined) return value;
    const names = new Set([...Object.keys(one.properties), ...Object.keys(other.properties)]);
    const property = [...names].find(
      (name) =>
        name !== "encode" &&
        name !== "reset" &&
        !this.#isSame(one.properties[name], other.properties[name]),
    );
    if (property !== undefined) return `Also changes ${one.name}->${property}`;
    return isSame(rest(one), rest(other)) ? undefined : `Also changes ${one.name}`;
  }
}

/** What has a comparison of its own. */
function rest(instance: Instance) {
  const { children: _, enums: _enums, properties: _properties, ...own } = instance;
  return { ...own, reset: undefined };
}

/**
 * Something beside the text of an enum that a change of it changes, and that the page did not tell.
 * A value of an enum can stand in any expression, so this compares all there is.
 */
export function enumStray(before: RegisterMap, after: RegisterMap, edit: EnumEdit) {
  const comparing = new Comparing(edit);
  const now = [...after.walk()];
  const old = [...before.walk()];
  for (const [at, one] of old.entries()) {
    const other = now[at];
    const stray = other ? comparing.strayIn(one, other) : `Also changes ${one.name}`;
    if (stray !== undefined) return stray;
  }
  const { missing } = comparing;
  if (missing !== undefined) return `${missing.split(".").at(-1)} stays`;
  return now.length > old.length ? `Also changes ${now[old.length]?.name}` : undefined;
}
