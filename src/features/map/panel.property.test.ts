import { expect, test } from "bun:test";
import { Effect, Queue } from "effect";
import { array, assert, asyncProperty, constantFrom, integer, oneof, record } from "fast-check";
import { Arranging } from "#features/arrange";
import { startCompiler, type Declaration, type FieldEnums, type Sheet } from "#features/compile";
import { Editing } from "#features/edit";
import { documentOf } from "../../../tests/support/document.ts";
import { nodeNamed, startSheets } from "../../../tests/support/sheet.ts";
import { Shown } from "../../../tests/support/shown.svelte.ts";
import { MapState, type MapHost } from "./map.svelte.ts";

const FIELD = "field { sw = rw; hw = r; }";

const BASE_TEXT = `
enum rate_e { slow = 0; fast = 1; };
addrmap top {
  reg {
    ${FIELD} A[0:0] = 0x0;
    field { sw = rw; hw = r; encode = rate_e; } B[3:2] = 0x1;
    ${FIELD} C[7:4] = 0x2;
  } R0 @ 0x0;
  reg {
    ${FIELD} X[1:0] = 0x0;
    ${FIELD} Y[5:4] = 0x1;
  } R1 @ 0x4;
  reg {} R_EMPTY @ 0x8;
};
`;

const REORDERED_TEXT = BASE_TEXT.replace("A[0:0]", "A[15:15]");
const REDUCED_TEXT = BASE_TEXT.replace(
  "    field { sw = rw; hw = r; encode = rate_e; } B[3:2] = 0x1;\n",
  "",
);

const { sheet: BASE_SHEET, enums: BASE_ENUMS } = await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const document = yield* documentOf(BASE_TEXT);
      const ready = yield* Queue.unbounded<{ readonly sheet: Sheet; readonly enums: FieldEnums }>();
      let current: Sheet | undefined;
      const compiler = yield* startCompiler(
        document,
        ({ sheet, enums, revision }) => {
          if (sheet && revision === document.view().revision) current = sheet;
          if (sheet && enums) Queue.offerUnsafe(ready, { sheet, enums });
        },
        () => {
          if (!current) return undefined;
          const node = nodeNamed(current, "R0");
          const field = current.fields(node).findIndex(({ name }) => name === "B");
          return field < 0
            ? undefined
            : { about: "enums", places: [current.fieldPlace({ node, field })] };
        },
      );
      compiler.ask();
      return yield* Queue.take(ready);
    }),
  ),
);

const [REORDERED_SHEET, REDUCED_SHEET] = await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const compile = yield* startSheets;
      return [yield* compile(REORDERED_TEXT), yield* compile(REDUCED_TEXT)] as const;
    }),
  ),
);

const SHEETS = [BASE_SHEET, REORDERED_SHEET, REDUCED_SHEET] as const;
const REGS = ["R0", "R1", "R_EMPTY"] as const;
type Register = (typeof REGS)[number];

type Action =
  | { readonly kind: "selectField"; readonly index: number }
  | { readonly kind: "showProperties"; readonly scope: "field" | "register" }
  | { readonly kind: "toggleProperties" }
  | { readonly kind: "hideProperties" }
  | { readonly kind: "openEnum"; readonly isNew: boolean }
  | { readonly kind: "typeEnum"; readonly text: string }
  | { readonly kind: "typeCell"; readonly text: string }
  | { readonly kind: "bitsReorder" }
  | { readonly kind: "removeField" }
  | { readonly kind: "switchRegister"; readonly reg: Register; readonly field: number }
  | { readonly kind: "focusRegister" }
  | { readonly kind: "leaveBox" }
  | { readonly kind: "goBack" }
  | { readonly kind: "besideCaret"; readonly reg: Register; readonly field: number }
  | { readonly kind: "closeRegister" }
  | { readonly kind: "toggleSource" }
  | { readonly kind: "deliverEnums" };

const actionArb = oneof(
  record({ kind: constantFrom("selectField" as const), index: integer({ min: 0, max: 2 }) }),
  record({
    kind: constantFrom("showProperties" as const),
    scope: constantFrom("field" as const, "register" as const),
  }),
  record({ kind: constantFrom("toggleProperties" as const) }),
  record({ kind: constantFrom("hideProperties" as const) }),
  record({ kind: constantFrom("openEnum" as const), isNew: constantFrom(true, false) }),
  record({ kind: constantFrom("typeEnum" as const), text: constantFrom("foo", "bar", "") }),
  record({ kind: constantFrom("typeCell" as const), text: constantFrom("0x1", "0x2") }),
  record({ kind: constantFrom("bitsReorder" as const) }),
  record({ kind: constantFrom("removeField" as const) }),
  record({
    kind: constantFrom("switchRegister" as const),
    reg: constantFrom(...REGS),
    field: integer({ min: -1, max: 2 }),
  }),
  record({ kind: constantFrom("focusRegister" as const) }),
  record({ kind: constantFrom("leaveBox" as const) }),
  record({ kind: constantFrom("goBack" as const) }),
  record({
    kind: constantFrom("besideCaret" as const),
    reg: constantFrom(...REGS),
    field: integer({ min: -1, max: 2 }),
  }),
  record({ kind: constantFrom("closeRegister" as const) }),
  record({ kind: constantFrom("toggleSource" as const) }),
  record({ kind: constantFrom("deliverEnums" as const) }),
);

interface HarnessState {
  readonly shown: Shown;
  sheetIndex: number;
  asked: number;
  savedOpen: boolean;
}

function placeIn(sheet: Sheet | undefined, { node, field }: Declaration) {
  if (!sheet || node < 0 || node >= sheet.size || !sheet.isRegister(node)) return undefined;
  if (field >= sheet.fieldCount(node)) return undefined;
  return {
    node: { from: node * 100, to: node * 100 + 50 },
    instance: 0,
    field:
      field < 0
        ? undefined
        : { from: node * 100 + field * 10 + 1, to: node * 100 + field * 10 + 9 },
  };
}

function enumsOf(shown: Shown, field: Declaration) {
  if (!shown.sheet || !shown.enumsReady) return undefined;
  const ready = shown.enumsReady;
  if (ready.node !== field.node || ready.field !== field.field) return undefined;
  return BASE_ENUMS.isOf(shown.sheet, field) ? BASE_ENUMS : undefined;
}

function makeEditing(shown: Shown) {
  return new Editing({
    sheet: () => shown.sheet,
    selected: () => shown.selected,
    elementOf: () => 0,
    isOpen: () => shown.open && shown.source !== "below",
    canEdit: () => true,
    declared: () => undefined,
    placeOf: (declaration) => placeIn(shown.sheet, declaration),
    find: () => shown.selected,
    enumsOf: (field) => enumsOf(shown, field),
    change: () => () => false,
    isChanging: () => false,
    changed: Effect.void,
    preview: () => undefined,
    focus: () => undefined,
    refuse: () => undefined,
  });
}

function makeArranging(state: HarnessState, editing: Editing) {
  const { shown } = state;
  return new Arranging({
    sheet: () => shown.sheet,
    selected: () => shown.selected,
    chosen: () => [],
    choose: () => undefined,
    elementOf: () => 0,
    declared: () => undefined,
    assignmentsTo: () => 0,
    ask: () => {
      state.asked += 1;
    },
    change: () => () => false,
    select: (node) => {
      shown.selected = { node, field: -1 };
    },
    show: () => Promise.resolve(),
    open: () => Promise.resolve(),
    between: () => [],
    askFolder: () => undefined,
    editing,
  });
}

function makeHost(
  state: HarnessState,
  editing: Editing,
  arranging: Arranging,
  follow: () => void,
): MapHost {
  const { shown } = state;
  return {
    get sheet() {
      return shown.sheet;
    },
    comparison: undefined,
    get selected() {
      return shown.selected;
    },
    get open() {
      return shown.open && shown.source !== "below";
    },
    broken: new Set(),
    get source() {
      return shown.source;
    },
    declaration: () => "",
    select: (declaration, open) => {
      if (declaration.node !== shown.selected?.node) editing.leave();
      shown.selected = declaration;
      shown.open = open;
      if (shown.source !== "below") follow();
    },
    closeRegister: () => {
      editing.leave();
      shown.open = false;
    },
    strips: [],
    panelStrips: [],
    hasPanel: false,
    editing,
    arranging,
    canEdit: true,
    enumsOf: (field) => enumsOf(shown, field),
    ask: () => {
      state.asked += 1;
    },
    undo: () => undefined,
  };
}

function checkInvariants(shown: Shown, map: MapState, host: MapHost, editing: Editing) {
  const props = map.properties;
  const openNode = map.openNode;
  if (props !== undefined && props >= 0) {
    expect(host.open).toBe(true);
    expect(host.selected?.node).toBe(openNode);
    expect(host.selected?.field).toBe(props);
    expect(props).toBeLessThan(shown.sheet?.fieldCount(openNode) ?? 0);
  }
  if (map.editsEnum) {
    expect(props).toBeDefined();
    expect(props ?? -1).toBeGreaterThanOrEqual(0);
    expect(editing.enumeration.isFor(openNode, props ?? -1)).toBe(true);
  }
  if (openNode < 0) {
    expect(props).toBeUndefined();
    expect(map.editsEnum).toBe(false);
  }
  if (host.open) expect(editing.enumeration.isOpen).toBe(map.editsEnum);
}

function applySheet(
  state: HarnessState,
  editing: Editing,
  nextIndex: number,
  followName: string | undefined,
) {
  const { shown } = state;
  const prevSheet = shown.sheet ?? BASE_SHEET;
  state.sheetIndex = nextIndex;
  const next = SHEETS[nextIndex] ?? BASE_SHEET;
  shown.sheet = next;
  if (!shown.selected) return;
  const node = nodeNamed(next, prevSheet.name(shown.selected.node));
  const count = next.fieldCount(node);
  const found = followName
    ? next.fields(node).findIndex(({ name }) => name === followName)
    : shown.selected.field;
  const field = found >= 0 && found < count ? found : -1;
  shown.selected = { node, field };
  editing.enumeration.follow((open) =>
    field >= 0 && open.node === node ? { ...open, node, box: { field } } : undefined,
  );
}

function targetField(sheet: Sheet, reg: Register, field: number) {
  const node = nodeNamed(sheet, reg);
  const count = sheet.fieldCount(node);
  return { node, field: field >= 0 && count > 0 ? field % count : -1 };
}

async function runNavigation(
  action: Extract<Action, { kind: "focusRegister" | "leaveBox" | "goBack" | "besideCaret" }>,
  state: HarnessState,
  map: MapState,
  host: MapHost,
) {
  const { shown } = state;
  const sheet = shown.sheet ?? BASE_SHEET;
  if (action.kind === "focusRegister") {
    if (map.openNode >= 0) await map.focusRegister(map.openNode);
    return;
  }
  if (action.kind === "leaveBox") {
    if (map.openNode >= 0) await map.escapeRegister(null);
    return;
  }
  if (action.kind === "goBack") {
    if (host.open) await map.escapeRegister();
    return;
  }
  shown.source = "beside";
  shown.selected = targetField(sheet, action.reg, action.field);
  if (host.open) map.followSelection();
}

async function runAction(
  action: Action,
  state: HarnessState,
  map: MapState,
  host: MapHost,
  editing: Editing,
) {
  const { shown } = state;
  const sheet = shown.sheet ?? BASE_SHEET;
  const openNode = map.openNode;
  switch (action.kind) {
    case "selectField": {
      const count = openNode >= 0 ? sheet.fieldCount(openNode) : 0;
      if (count === 0) break;
      const wasClosed = map.properties === undefined;
      map.selectField(openNode, action.index % count);
      if (wasClosed) expect(map.properties).toBeUndefined();
      break;
    }
    case "showProperties": {
      await map.showProperties(action.scope);
      if (action.scope === "field" && map.openNode >= 0) {
        if (sheet.fieldCount(map.openNode) > 0) {
          expect(host.selected?.field ?? -1).toBeGreaterThanOrEqual(0);
        } else {
          expect(map.properties).toBe(-1);
        }
      }
      break;
    }
    case "toggleProperties":
      await map.toggleProperties();
      break;
    case "hideProperties":
      map.closeProperties();
      break;
    case "openEnum": {
      const field = map.properties;
      if (field !== undefined && field >= 0) editing.enumeration.show(field, action.isNew);
      break;
    }
    case "typeEnum":
      if (editing.enumeration.isOpen)
        editing.enumeration.type({ row: -1, key: "name" }, action.text);
      break;
    case "typeCell":
      if (openNode >= 0 && (shown.selected?.field ?? -1) >= 0) {
        editing.type({ field: shown.selected?.field ?? 0, key: "reset" }, action.text);
      }
      break;
    case "bitsReorder": {
      const name =
        shown.selected && shown.selected.field >= 0
          ? sheet.fields(shown.selected.node)[shown.selected.field]?.name
          : undefined;
      applySheet(state, editing, state.sheetIndex === 1 ? 0 : 1, name);
      break;
    }
    case "removeField":
      map.closeProperties();
      applySheet(state, editing, 2, "A");
      break;
    case "switchRegister": {
      if (shown.source === "below") break;
      const { node, field } = targetField(sheet, action.reg, action.field);
      await map.open(node, field);
      break;
    }
    case "focusRegister":
    case "leaveBox":
    case "goBack":
    case "besideCaret":
      await runNavigation(action, state, map, host);
      break;
    case "closeRegister":
      if (host.open) await map.close();
      break;
    case "toggleSource":
      if (shown.source === "closed") {
        state.savedOpen = shown.open;
        shown.source = "below";
      } else {
        if (shown.source === "below") shown.open = state.savedOpen;
        shown.source = "closed";
        map.followSelection();
      }
      break;
    case "deliverEnums":
      if (state.asked > 0 && map.openNode >= 0 && (map.properties ?? -1) >= 0) {
        shown.enumsReady = { node: map.openNode, field: map.properties ?? 0 };
      }
      break;
  }
}

function makeHarness() {
  const shown = new Shown();
  shown.sheet = SHEETS[0];
  shown.selected = { node: nodeNamed(SHEETS[0], "R0"), field: -1 };
  shown.open = true;
  shown.source = "closed";
  const state: HarnessState = { shown, sheetIndex: 0, asked: 0, savedOpen: true };
  const editing = makeEditing(shown);
  const arranging = makeArranging(state, editing);
  const host = makeHost(state, editing, arranging, () => map.followSelection());
  const map = new MapState(host);
  return {
    shown,
    map,
    host,
    editing,
    step: async (action: Action) => {
      await runAction(action, state, map, host, editing);
      checkInvariants(shown, map, host, editing);
    },
    check: () => checkInvariants(shown, map, host, editing),
  };
}

test("the inspector and enum follow the selection through navigation and edits", () => {
  return assert(
    asyncProperty(array(actionArb, { minLength: 1, maxLength: 40 }), async (actions) => {
      const harness = makeHarness();
      harness.check();
      for (const action of actions) await harness.step(action);
    }),
    { numRuns: 200 },
  );
});

test("switching rows ends the enum draft and moves the inspector to the new field", async () => {
  const { map, host, editing, check } = makeHarness();
  const r0 = nodeNamed(BASE_SHEET, "R0");
  map.selectField(r0, 0);
  await map.showProperties("field");
  expect(map.properties).toBe(0);
  editing.enumeration.show(0, true);
  editing.enumeration.type({ row: -1, key: "name" }, "foo");
  expect(map.editsEnum).toBe(true);

  map.selectField(r0, 1);
  expect(editing.enumeration.isOpen).toBe(false);
  expect(map.editsEnum).toBe(false);
  expect(host.selected).toEqual({ node: r0, field: 1 });
  expect(map.properties).toBe(1);
  check();
});

test("typing in a field cell while an enum draft is open leaves the enum cleanly", async () => {
  const { map, editing, check } = makeHarness();
  const r0 = nodeNamed(BASE_SHEET, "R0");
  map.selectField(r0, 0);
  await map.showProperties("field");
  editing.enumeration.show(0, true);
  expect(editing.enumeration.isOpen).toBe(true);

  editing.type({ field: 0, key: "reset" }, "0x1");
  expect(editing.enumeration.isOpen).toBe(false);
  expect(map.editsEnum).toBe(false);
  check();
});

test("returning to the register ends field inspection until it is opened again", async () => {
  const { map, editing, check } = makeHarness();
  const r0 = nodeNamed(BASE_SHEET, "R0");
  map.selectField(r0, 0);
  await map.showProperties("field");
  editing.enumeration.show(0, true);
  await map.focusRegister(r0);
  expect(map.properties).toBeUndefined();
  expect(editing.enumeration.isOpen).toBe(false);
  map.selectField(r0, 1);
  expect(map.properties).toBeUndefined();
  expect(editing.enumeration.isOpen).toBe(false);
  check();
});
