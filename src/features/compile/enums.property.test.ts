import { expect, test } from "bun:test";
import {
  array,
  asyncProperty,
  assert,
  bigInt,
  boolean,
  constantFrom,
  integer,
  nat,
  option,
  pre,
  record,
  uniqueArray,
  type Arbitrary,
} from "fast-check";
import { edited } from "../../../tests/support/edited.ts";
import { enumEdit } from "../../../tests/support/enums.ts";
import type { EnumContent } from "./edits.ts";
import type { Sheet } from "./sheet.ts";

const RUNS = Number(process.env["RUNS"] ?? 100);

type Of<Kind> = Kind extends Arbitrary<infer Value> ? Value : never;
type Values = Readonly<Record<string, bigint>>;

interface Enum {
  readonly name: string;
  readonly values: Values;
}

/** What a field has. An enum is its place in the text, because many have the same name. */
interface Has {
  readonly encode: string | undefined;
  readonly reset: { readonly from: string; readonly member: string } | undefined;
  /** The part of the text that sets its enum. */
  readonly source: string;
}

const names = constantFrom("a_e", "b_e");
const named = record({ name: names, member: constantFrom("off", "on") });
const values = uniqueArray(bigInt(0n, 15n), { minLength: 2, maxLength: 2 }).map(
  ([off = 0n, on = 1n]): Values => ({ off, on }),
);
const enums = uniqueArray(record({ name: names, values }), { selector: ({ name }) => name });
const field = record({ encode: names, reset: named }, { requiredKeys: [] });
const body = record({ enums, fields: array(field, { minLength: 2, maxLength: 2 }) });
type Body = Of<typeof body>;

const design = record({
  file: enums,
  top: enums,
  /** An enum that takes a value from another one. */
  derived: option(named, { nil: undefined, freq: 2 }),
  types: record({ r_t: body, s_t: body }),
  own: body,
  outside: option(record({ register: constantFrom("A", "B", "C"), encode: names }), {
    nil: undefined,
  }),
});

const wish = record({
  field: nat(),
  isNew: integer({ min: 0, max: 3 }).map((one) => one === 0),
  name: constantFrom("", "", "", "", "", "c_e", "a_e", "b_e", "r_t", "s_t"),
  values,
  isRenamed: boolean(),
  isAdded: boolean(),
  isRemoved: integer({ min: 0, max: 3 }).map((one) => one === 0),
});

/** The text, and what each field of it has. */
class Model {
  readonly text: string;
  readonly enums = new Map<string, Enum>();
  readonly fields = new Map<string, Has>();
  /** The values that the text names, with the first name around each, also in a type without a use. */
  readonly used = new Map<string, string>();
  readonly derived: string | undefined;

  constructor({ file, top, derived, types, own, outside }: Of<typeof design>) {
    const lines = this.#enumsIn("file", file);
    const bodies = new Map(
      Object.entries(types).map(([name, one]) => [name, this.#bodyOf(name, one, ["file"])]),
    );
    for (const [name, { text }] of bodies) lines.push(`reg ${name} { ${text} };`);
    lines.push("addrmap top {", ...this.#enumsIn("top", top));
    const from = derived && this.#find(derived.name, ["top", "file"]);
    if (derived && from !== undefined) {
      this.derived = this.#use(from, derived.member, "d_e");
      lines.push(`enum d_e { x = ${derived.name}::${derived.member}; };`);
    }
    const ownBody = this.#bodyOf("own", own, ["top", "file"]);
    // Nothing uses the other type.
    const shared = bodies.get("r_t");
    lines.push("r_t A; r_t B;", `reg { ${ownBody.text} } C;`);
    for (const register of ["A", "B"]) this.#place(register, shared?.fields ?? []);
    this.#place("C", ownBody.fields);
    const set = outside && this.#find(outside.encode, ["top", "file"]);
    if (outside && set !== undefined) {
      const path = `${outside.register}.F0`;
      lines.push(`${path}->encode = ${outside.encode};`);
      const before = this.fields.get(path);
      this.fields.set(path, { encode: set, reset: before?.reset, source: path });
    }
    this.text = [...lines, "};\n"].join("\n");
  }

  #enumsIn(scope: string, all: readonly Enum[]) {
    return all.map((one) => {
      this.enums.set(`${scope}.${one.name}`, one);
      const members = Object.entries(one.values).map(([name, value]) => `${name} = ${value};`);
      return `enum ${one.name} { ${members.join(" ")} };`;
    });
  }

  #find(name: string, scopes: readonly string[]) {
    return scopes.map((scope) => `${scope}.${name}`).find((one) => this.enums.has(one));
  }

  #use(from: string, member: string, user: string) {
    const value = `${from}.${member}`;
    if (!this.used.has(value)) this.used.set(value, user);
    return value;
  }

  #bodyOf(scope: string, { enums: own, fields }: Body, around: readonly string[]) {
    const texts = this.#enumsIn(scope, own);
    const scopes = [scope, ...around];
    const found = fields.map(({ encode = "", reset }, index): Has => {
      const from = reset && this.#find(reset.name, scopes);
      if (reset && from !== undefined) this.#use(from, reset.member, `F${index}`);
      return {
        encode: this.#find(encode, scopes),
        reset: reset && from !== undefined ? { from, member: reset.member } : undefined,
        source: `${scope}.${index}`,
      };
    });
    for (const [index, has] of found.entries()) {
      const { encode, reset } = fields[index] ?? {};
      const set = has.encode === undefined ? "" : `encode = ${encode};`;
      const value = has.reset && reset ? ` = ${reset.name}::${reset.member}` : "";
      texts.push(`field { ${set} } F${index}[4]${value};`);
    }
    return { text: texts.join(" "), fields: found };
  }

  #place(register: string, fields: readonly Has[]) {
    for (const [index, has] of fields.entries()) this.fields.set(`${register}.F${index}`, has);
  }

  /** What the map must show. */
  get shown() {
    return [...this.fields].map(([path, { encode, reset }]) => {
      const one = encode === undefined ? undefined : this.enums.get(encode);
      const value = reset && this.enums.get(reset.from)?.values[reset.member];
      return [path, one?.name, one?.values ?? {}, value];
    });
  }

  /** Changes the enum, or gives the reason why the map cannot. */
  change({ path, from, to }: { path: string; from: string | undefined; to: EnumContent }) {
    const old = from === undefined ? undefined : this.enums.get(from);
    const taken = ["r_t", "s_t", "d_e", ...[...this.enums.values()].map(({ name }) => name)];
    if (to.name !== old?.name && taken.includes(to.name)) return "Name in use";
    const now = Object.fromEntries(to.members.map(({ name, value }) => [name, value]));
    if (!old || from === undefined) {
      const source = this.fields.get(path)?.source;
      for (const [one, has] of this.fields)
        if (has.source === source) this.fields.set(one, { ...has, encode: "new" });
      this.enums.set("new", { name: to.name, values: now });
      return "";
    }
    const gone = Object.keys(old.values).filter((one) =>
      to.members.every(({ was }) => was !== one),
    );
    const user = gone.map((member) => this.used.get(`${from}.${member}`)).find(Boolean);
    if (user !== undefined) return `Used by ${user}`;
    for (const [member, value] of Object.entries(old.values)) {
      const next = to.members.find(({ was }) => was === member);
      if (next?.value !== value && this.derived === `${from}.${member}`) return "Also changes d_e";
      for (const [one, { reset, ...has }] of this.fields) {
        if (reset?.from !== from || reset.member !== member || !next) continue;
        this.fields.set(one, { ...has, reset: { from: `${from}+`, member: next.name } });
      }
    }
    for (const [one, { reset, ...has }] of this.fields)
      if (reset?.from === `${from}+`) this.fields.set(one, { ...has, reset: { ...reset, from } });
    this.enums.set(from, { name: to.name, values: now });
    return "";
  }
}

function placeOf(sheet: Sheet, path: string) {
  const [register = "", name = ""] = path.split(".");
  const node = sheet.nodeAt(register);
  return { node, field: sheet.fields(node).findIndex((one) => one.name === name) };
}

function shownIn(sheet: Sheet | undefined, paths: Iterable<string>) {
  if (!sheet) return [];
  return [...paths].map((path) => {
    const place = placeOf(sheet, path);
    const members = sheet.members(place.node, place.field);
    return [
      path,
      sheet.settings(place).get("encode"),
      Object.fromEntries(members.map(({ name, value }) => [name, value])),
      sheet.fields(place.node)[place.field]?.reset,
    ];
  });
}

type Wish = Of<typeof wish>;

/** The enum after the change: a value can go, get another name or number, or a new one behind it. */
function contentOf({ values: { off = 0n, on = 1n }, ...wanted }: Wish, name: string): EnumContent {
  const free = [0n, 1n, 2n].find((value) => value !== off && value !== on) ?? 3n;
  const last = { name: wanted.isRenamed ? "run" : "on", value: on, was: "on" };
  return {
    name,
    members: [
      { name: "off", value: off, was: "off" },
      ...(wanted.isRemoved ? [] : [last]),
      ...(wanted.isAdded ? [{ name: "more", value: free }] : []),
    ],
  };
}

function hasContent({ name, values: now }: Enum, to: EnumContent) {
  const members = to.members.map((one) => [one.name, one.value] as const);
  return name === to.name && Bun.deepEquals(now, Object.fromEntries(members));
}

test("a change of an enum changes the fields that the page told, and nothing else", async () => {
  const ended = new Map<string, number>();
  const tells = asyncProperty(design, wish, async (parts, wanted) => {
    const model = new Model(parts);
    const paths = [...model.fields.keys()];
    const path = paths[wanted.field % paths.length] ?? "";
    const own = model.fields.get(path)?.encode;
    const isNew = wanted.isNew || own === undefined;
    const old = isNew ? undefined : model.enums.get(own);
    const to = contentOf(wanted, wanted.name || (old?.name ?? "c_e"));
    // The form does not send a change that changes nothing.
    pre(!old || !hasContent(old, to));
    const result = await edited(model.text, async (sheet, declared, enumsOf) => {
      expect(shownIn(sheet, paths)).toEqual(model.shown);
      const place = placeOf(sheet, path);
      const known = isNew ? undefined : await enumsOf(place);
      return [enumEdit(sheet, declared, { field: place, to, enums: known })];
    });
    const refusal = model.change({ path, to, from: isNew ? undefined : own });
    expect(result.refusal).toBe(refusal);
    if (refusal === "") expect(shownIn(result.after, paths)).toEqual(model.shown);
    else expect(result.text).toBe(model.text);
    const kind = refusal || (isNew ? "new" : "changed");
    ended.set(kind, (ended.get(kind) ?? 0) + 1);
  });
  await assert(tells, { numRuns: RUNS });
  if (process.env["RUNS"] !== undefined) console.log(ended);
}, 600_000);
