import {
  array,
  constantFrom,
  nat,
  option,
  PreconditionFailure,
  record,
  toStringMethod,
  type Arbitrary,
  type UniversalPlugin,
} from "fast-check";

/** A register or a container of a random map. */
interface Part {
  readonly kind: "reg" | "regfile" | "addrmap" | "mem";
  readonly width: number;
  readonly access: number;
  readonly count: number;
  readonly address: number | undefined;
  readonly stride: number | undefined;
  readonly alignment: string;
  /** What the body of a container starts with. */
  readonly head: string;
  readonly isAbsent: boolean;
  readonly inside: readonly Part[];
}

const own = {
  width: constantFrom(16, 32, 32, 64, 128),
  access: constantFrom(8, 16, 16),
  count: constantFrom(1, 1, 1, 2, 3),
  address: option(nat(12), { nil: undefined, freq: 2 }),
  stride: option(nat(3), { nil: undefined, freq: 3 }),
  alignment: constantFrom(
    "",
    "",
    "",
    "",
    " %= 0x20",
    " %= (8'd16)",
    " `ALIGN(32)",
    " /* @ %= 64 */",
  ),
  isAbsent: constantFrom(...Array.from({ length: 24 }, (_, index) => index === 9)),
};
const MODES = [
  "addressing = compact;",
  "addressing = fullalign;",
  "alignment = 16;",
  "default regwidth = 8;",
  "default regwidth = 64;",
];
const registers: Arbitrary<Part> = record({
  kind: constantFrom("reg"),
  ...own,
  head: constantFrom(""),
  inside: constantFrom<readonly Part[]>([]),
});
const memories: Arbitrary<Part> = record({
  kind: constantFrom("mem"),
  ...own,
  head: constantFrom(
    "mementries = 64; memwidth = 32;",
    "mementries = 64; memwidth = 12;",
    "mementries = 4; memwidth = 32;",
  ),
  inside: array(
    record({
      kind: constantFrom("reg"),
      ...own,
      head: constantFrom(""),
      inside: constantFrom<readonly Part[]>([]),
      width: constantFrom(16),
      alignment: constantFrom(""),
    }),
    { minLength: 1, maxLength: 3 },
  ),
});
function files(inside: Arbitrary<Part>, kind: "regfile" | "addrmap", heads: readonly string[]) {
  return record({
    kind: constantFrom(kind),
    ...own,
    head: constantFrom("", "", ...heads),
    inside: array(inside, { minLength: 1, maxLength: 3 }),
  });
}
const parts = (inside: Arbitrary<Part>) => array(inside, { minLength: 2, maxLength: 5 });
const OF_FILE = ["alignment = 16;", "default regwidth = 16;"];

const shapes = record({
  mode: constantFrom("", "", ...MODES),
  all: record({
    registers: parts(registers),
    files: parts(files(registers, "regfile", OF_FILE)),
    deep: parts(files(files(registers, "regfile", OF_FILE), "regfile", OF_FILE)),
    maps: parts(files(files(registers, "regfile", OF_FILE), "addrmap", MODES)),
    memories: array(memories, { maxLength: 1 }),
  }),
  order: array(nat(), { minLength: 4, maxLength: 9 }),
  isTight: constantFrom(false, false, false, true),
  isBridge: constantFrom(...Array.from({ length: 12 }, (_, index) => index === 9)),
});
type RandomMap = typeof shapes extends Arbitrary<infer T> ? T : never;

/** Another address for one node, or none. The numbers of the nodes are those of the map. */
export interface Change {
  readonly node: number;
  readonly to: bigint | undefined;
}

interface Next {
  number: number;
  /** Whether the text gives only little space, so that something larger comes onto the next. */
  readonly isTight: boolean;
  readonly change: Change | undefined;
}

function partText(part: Part, name: string, next: Next): string {
  const isChanged = !part.isAbsent && next.change?.node === next.number;
  if (!part.isAbsent) next.number += 1;
  /** Enough for all that stands inside, so that most of the maps have no overlap. */
  const room = (next.isTight ? 0x100 : 0x40000) >> (3 * (name.split("_").length - 1));
  const start = Number(name.split(/\D/u).at(-1)) * room;
  const given =
    part.address === undefined ? undefined : start + part.address * (next.isTight ? 4 : 32);
  const address = isChanged ? next.change?.to : given;
  // What stands in something absent is no node either.
  const inner = part.isAbsent ? { ...next, number: 0, change: undefined } : next;
  const inside = part.inside.map((one, index) => partText(one, `${name}_${index}`, inner));
  const settings =
    part.kind === "reg"
      ? [`regwidth = ${part.width}; accesswidth = ${part.access}; field { sw = rw; } f;`]
      : [part.head, ...inside];
  const absent = part.isAbsent ? ["ispresent = false;"] : [];
  const dimensions = part.count > 1 ? `[${part.count}]` : "";
  const place = address === undefined ? "" : ` @ ${address}`;
  const isStrided = part.count > 1 && part.stride !== undefined;
  const step = (part.kind === "reg" ? 16 : Math.max(4, room / 4)) * ((part.stride ?? 0) + 1);
  const stride = isStrided ? ` += ${step}` : "";
  // An address and an alignment exclude each other, and an edit writes none.
  const alignment = place === "" && part.address === undefined ? part.alignment : "";
  const kind = part.kind === "mem" ? "external mem" : part.kind;
  const body = [...absent, ...settings].join(" ");
  return `${kind} { ${body} } ${name}${dimensions}${place}${stride}${alignment};`;
}

/** The parts in the order of the text, each with a name. */
export function mapText({ mode, all, order, isTight, isBridge }: RandomMap, change?: Change) {
  const { registers: lone, files: some, deep, maps: inner, memories: kept } = all;
  const pool = isBridge ? inner : [...lone, ...some, ...deep, ...inner, ...kept];
  const chosen = order
    .map((place) => pool[place % pool.length])
    .filter((part) => part !== undefined);
  const next = { number: 0, isTight, change };
  const inside = chosen.map((part, index) => partText(part, `N${index}`, next)).join("\n");
  return `\`define ALIGN(n) %= n\naddrmap top { ${isBridge ? "bridge; " : ""}${mode}\n${inside}\n};`;
}

const MOST_SEARCH = 2000;

/** Ends the search for a smaller example. It can take minutes for a map with many parts. */
const endSearch: UniversalPlugin = () => {
  let end = Number.POSITIVE_INFINITY;
  const follow = <T>(failure: T) => {
    if (failure !== null && !PreconditionFailure.isFailure(failure)) {
      end = Math.min(end, performance.now() + MOST_SEARCH);
    }
    return failure;
  };
  return {
    decorateRun: (run) => (value, context) => {
      if (performance.now() > end) return new PreconditionFailure(true);
      const failure = run(value, context);
      return failure instanceof Promise ? failure.then(follow) : follow(failure);
    },
  };
};

/** The milliseconds for a test. */
export const LIMIT = process.env["RUNS"] === undefined ? 20_000 : 100_000;

export const RUNS = { numRuns: Number(process.env["RUNS"] ?? 200), plugins: [endSearch] };

/** A report of a failure shows the text instead of all parts. */
export const maps = shapes.map((map) => ({ ...map, [toStringMethod]: () => mapText(map) }));
