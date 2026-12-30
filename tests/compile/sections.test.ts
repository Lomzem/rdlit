import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { MapState } from "#features/map";
import { startBoxes } from "../support/boxes.ts";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";
import { tracesOf } from "./traces.ts";

const TEXT = `property doc_group { type = string[]; component = reg; };
addrmap top {
  reg { doc_group = '{"Bus"}; field { sw = rw; } data[8]; } READY @ 0;
  regfile {
    reg { doc_group = '{"Channel"}; field { sw = rw; } data[8]; } CTRL @ 0;
  } port[2] @ 0x100 += 0x20;
};`;
const Step = Schema.Struct({
  step: Schema.Literals([
    "Init",
    "Collapse",
    "Expand",
    "Toggle",
    "Find",
    "Open",
    "Reveal",
    "Invalid",
    "Cancel",
    "Group",
  ]),
  target: Schema.String,
  folded: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.String),
  owner: Schema.String,
  draft: Schema.String,
  query: Schema.String,
  element: Schema.Int,
  ctrl: Schema.Struct({ path: Schema.String, address: Schema.Int, folder: Schema.String }),
});
type Step = typeof Step.Type;
const decode = Schema.decodeUnknownSync(Schema.Array(Schema.Array(Step)));

beforeAll(() => {
  HeldWorker.install();
  // MapState returns focus to a button after folding. Bun has no mounted controls.
  Object.assign(globalThis, {
    document: { getElementById: () => null, querySelector: () => null },
    HTMLInputElement: EventTarget,
  });
});
afterAll(() => {
  HeldWorker.remove();
  Reflect.deleteProperty(globalThis, "document");
  Reflect.deleteProperty(globalThis, "HTMLInputElement");
});

const answer = Effect.gen(function* () {
  yield* Effect.promise(() => Bun.sleep(0));
  yield* Effect.promise(async () => HeldWorker.current?.answer());
  yield* Effect.promise(() => Bun.sleep(0));
});

function mapOf({
  shown,
  editing,
  arranging,
  compiler,
  select,
  undo,
}: Effect.Success<ReturnType<typeof startBoxes>>) {
  shown.open = false;
  const map = new MapState({
    get sheet() {
      return shown.sheet;
    },
    get selected() {
      return shown.selected;
    },
    get open() {
      return shown.open;
    },
    editing,
    arranging,
    undo,
    canEdit: true,
    source: "closed",
    comparison: undefined,
    broken: new Set(),
    strips: [],
    panelStrips: [],
    hasPanel: false,
    declaration: () => "",
    enumsOf: () => undefined,
    ask: compiler.ask,
    select: ({ node, field }, open) => {
      const sheet = shown.sheet;
      if (!sheet) throw new Error("Missing map");
      select(sheet.name(node), field < 0 ? "" : sheet.field(node, field).name);
      shown.open = open;
      map.followSelection();
    },
    closeRegister: () => {
      shown.open = false;
    },
  });
  return map;
}

function check(map: MapState, state: Step, path: string[]) {
  const { sheet, editing } = map.host;
  const { rows } = map;
  if (!sheet || !rows) throw new Error("Missing map");
  const { owner, ctrl, query, folded, element, draft } = state;
  const visible = [0, 2].filter((node) => rows.of(node) >= 0).map((node) => sheet.name(node));
  expect({ path, visible: visible.toSorted() }).toEqual({ path, visible: state.rows.toSorted() });
  expect(map.hasCollapsed).toBe(folded.length > 0);
  expect(map.openNode < 0 ? "" : sheet.name(map.openNode)).toBe(owner);
  expect(map.properties).toBe(owner ? 0 : undefined);
  expect(editing.hasDraft).toBe(draft !== "");
  if (draft) {
    expect(editing.textIn({ field: 0, key: "bits" })).toBe("0:3");
    expect(editing.error).toBeDefined();
  }
  expect(map.target < 0 ? "" : sheet.name(map.target)).toBe(query);
  expect(sheet.path(0)).toBe("READY");
  expect(sheet.address(0)).toBe(0n);
  expect(sheet.folder(0)).toBe("Bus");
  expect(sheet.path(2)).toBe(ctrl.path);
  expect(sheet.address(2)).toBe(BigInt(ctrl.address));
  expect(sheet.folder(2)).toBe(ctrl.folder);
  const index = query ? 0 : element;
  expect(map.elementOf(1)).toBe(index);
  expect(map.addressOf(2)).toBe(BigInt(ctrl.address + index * 32));
  if (!query) expect(map.openElement(1)).toBe(folded.includes("port") ? -1 : element);
}

const replay = Effect.fnUntraced(function* (trace: readonly Step[]) {
  const document = yield* documentOf(TEXT);
  const boxes = yield* startBoxes(document);
  const { shown, editing, arranging } = boxes;
  const map = mapOf(boxes);
  yield* answer;
  yield* Effect.promise(() => map.chooseElement(1, 1));
  const path: string[] = [];
  for (const state of trace) {
    const { step, target } = state;
    path.push(`${step} ${target}`.trim());
    const node = target === "READY" ? 0 : 2;
    if (step === "Collapse") yield* Effect.promise(() => map.collapseAll());
    else if (step === "Expand") map.expandAll();
    else if (step === "Toggle" && target === "port")
      yield* Effect.promise(() => map.chooseElement(1, 1));
    else if (step === "Toggle") {
      const group = map.rows?.group(map.rows.headerOf(node));
      if (!group) throw new Error(`Missing heading for ${target}`);
      map.toggleGroup(group);
    } else if (step === "Open") {
      yield* Effect.promise(() => map.open(map.searching ? map.target : node, 0));
      yield* Effect.promise(() => map.showProperties("field"));
    } else if (step === "Find") yield* Effect.promise(() => map.search(target));
    else if (step === "Reveal") yield* Effect.promise(() => map.reveal(node));
    else if (step === "Invalid") editing.type({ field: 0, key: "bits" }, "0:3");
    else if (step === "Cancel") editing.cancel();
    else if (step === "Group") {
      arranging.pick(node);
      arranging.askFolder();
      arranging.moveTo("Bus");
      yield* answer;
      expect(shown.selected?.node).toBe(node);
    }
    check(map, state, path);
  }
});

test("folds, Find and reveal keep one visible editor and preserve hardware addresses", async () => {
  const traces = decode(await tracesOf("Sections", { seed: 3, count: 40, depth: 24 }));
  const paths = traces.map((trace) =>
    trace.map(({ step, target }) => `${step} ${target}`.trim()).join(" "),
  );
  for (const pair of [
    "Collapse Find CTRL Open CTRL",
    "Collapse Reveal CTRL",
    "Invalid CTRL Collapse",
    "Invalid READY Collapse",
    "Collapse Expand",
    "Group CTRL Toggle",
    "Toggle port",
    "Toggle READY",
    "Toggle CTRL",
  ]) {
    expect(
      paths.some((path) => path.includes(pair)),
      pair,
    ).toBe(true);
  }
  for (const trace of traces) await Effect.runPromise(Effect.scoped(replay(trace)));
}, 30_000);
