import { expect, test } from "bun:test";
import { array, assert, constantFrom, property } from "fast-check";
import { packed } from "#features/compile";
import { nodeNamed, sheetOf } from "../../../tests/support/sheet.ts";
import { fieldToOpen, find, markAddress, markText, matchingField, queryOf } from "./find.ts";

const REGISTERS = [
  { name: "CTRL", address: "0x0000", fields: ["enable", "mode"] },
  { name: "DMA_CTRL", address: "0x0010", fields: ["start", "burst_len"] },
  { name: "DMA_CTRL_EXT", address: "0x0014", fields: ["start"] },
  { name: "DMA_STATUS", address: "0x0110", fields: ["busy", "ctrl_error", "status"] },
  {
    name: "IRQ_MASK",
    address: "0x1100",
    fields: ["mask", "enable_all", "mode", "mode_ext", "irq_mask_value"],
  },
  { name: "IRQ_MASK_MODE_EXT", address: "0x1104", fields: ["value"] },
  { name: "FACE", address: "0x2000", fields: ["enable"] },
  { name: "EARLY", address: "0x01000000", fields: ["enable"] },
  { name: "LATE", address: "0x20211000", fields: ["enable"] },
] as const;

const sheet = await sheetOf(
  `addrmap top {\n${REGISTERS.map(({ name, address, fields }) => {
    const body = fields.map((field) => `field { sw = rw; } ${field}[4];`).join(" ");
    return `reg { ${body} } ${name} @ ${address};`;
  }).join("\n")}\n};\n`,
);

function search(text: string) {
  const { nodes, best } = find(sheet, queryOf(text));
  const names = [...nodes].map((node) => sheet.name(node));
  return { names, best: names[best] };
}

test.each([
  ["an address before a name", "110", "DMA_STATUS"],
  ["an address with 0x", "0x1100", "IRQ_MASK"],
  ["an exact name before a longer one", "dma_ctrl", "DMA_CTRL"],
  ["an exact name before one that contains it", "ctrl", "CTRL"],
  ["the start of a name before its middle", "dma", "DMA_CTRL"],
  ["the words of a name in any order", "ext dma", "DMA_CTRL_EXT"],
  ["a name before a field", "mask", "IRQ_MASK"],
  ["a field", "burst", "DMA_CTRL"],
  ["the last four digits before other places in an address", "1000", "LATE"],
  ["letters that are also digits, as a name", "face", "FACE"],
])("Enter opens %s", (_rule, text, name) => {
  expect(search(text).best).toBe(name);
});

type Register = (typeof REGISTERS)[number];

function hasAll({ name, address, fields }: Register, terms: readonly string[]) {
  const parts = [name, address.slice(2).padStart(8, "0"), ...fields].map(packed);
  return terms.every((term) => parts.some((part) => part.includes(term)));
}

test("a search finds each register whose name, address, folder or fields contain all words", () => {
  const words = constantFrom("ctrl", "dma", "enable", "0011", "err", "mask", "st", "x9");
  return assert(
    property(array(words, { minLength: 1, maxLength: 3 }), (terms) => {
      const expected = REGISTERS.filter((register) => hasAll(register, terms));
      expect(search(terms.join(" ")).names).toEqual(expected.map(({ name }) => name));
    }),
  );
});

function fieldFor(name: string, text: string) {
  const node = nodeNamed(sheet, name);
  return sheet.fields(node)[fieldToOpen(sheet, node, queryOf(text))]?.name;
}

test("a register query opens the register before a field with the same name", () => {
  expect(fieldFor("DMA_CTRL", "burst")).toBe("burst_len");
  expect(fieldFor("DMA_CTRL", "ctrl")).toBeUndefined();
  expect(fieldFor("DMA_STATUS", "110")).toBeUndefined();
  expect(fieldFor("DMA_STATUS", "status")).toBeUndefined();
  expect(fieldFor("DMA_STATUS", "dma_status")).toBeUndefined();
  expect(fieldFor("DMA_STATUS", "dma stat")).toBeUndefined();
});

test("only the last word chooses a field within an explicit register", () => {
  expect(search("IRQ_MASK 1100").best).toBe("IRQ_MASK");
  expect(fieldFor("IRQ_MASK", "IRQ_MASK 1100")).toBeUndefined();
  expect(fieldFor("IRQ_MASK", "IRQ_MASK mod")).toBe("mode_ext");
});

test.each([
  ["DMA_STATUS", "DMA_STATUS status", "status"],
  ["DMA_STATUS", "DMA_STATUS stat", "status"],
  ["DMA_STATUS", "DMA_STATUS.stat", "status"],
  ["IRQ_MASK", "IRQ_MASK mode", "mode"],
  ["IRQ_MASK", "IRQ_MASK.mode", "mode"],
])("Enter in %s opens the named field in %s", (name, text, field) => {
  expect(search(text).best).toBe(name);
  expect(fieldFor(name, text)).toBe(field);
});

test("a dotted path follows the register hierarchy in order, with or without the top map", async () => {
  const nested = await sheetOf(`
    reg ctrl_t { field {} mode[1]; field {} ctrl_value[1]; };
    addrmap soc {
      regfile { regfile { ctrl_t CTRL; } outer; } inner;
      regfile { regfile { ctrl_t CTRL; } inner; } outer;
    };`);
  for (const [text, expected] of [
    ["outer.inner.CTRL.mode", "mode"],
    ["soc.outer.inner.CTRL.mode", "mode"],
    ["soc.outer.inner.CTRL", undefined],
  ] as const) {
    const query = queryOf(text);
    const { nodes, best } = find(nested, query);
    expect([...nodes].map((node) => nested.path(node))).toEqual(["outer.inner.CTRL"]);
    const node = nodes[best] ?? -1;
    const field = fieldToOpen(nested, node, query);
    expect(nested.fields(node)[field]?.name).toBe(expected);
  }
});

test("an exact field name comes before a longer one", () => {
  expect(matchingField("CTRL", ["enable_all", "enable"], queryOf("enable"))).toBe(1);
});

test("the mark covers the match, also over the two parts of an address", () => {
  expect(markText("DMA_CTRL", queryOf("a_c"))).toEqual(["DM", "A_C", "TRL"]);
  expect(markAddress(["0x2021_", "0110"], queryOf("2101"))).toEqual([
    ["0x20", "21", "_"],
    ["", "01", "10"],
  ]);
});

test.each([
  ["alert test", "ALERT_TEST", ["", "ALERT_TEST", ""]],
  ["test alert", "ALERT_TEST", ["", "ALERT", "_", "TEST", ""]],
  ["alert x", "ALERT_TEST", ["", "ALERT", "_TEST"]],
  ["ert ale", "ALERT_TEST", ["", "ALE", "", "RT", "_TEST"]],
  ["x", "ALERT_TEST", ["ALERT_TEST"]],
])("%j marks what it finds in %s", (query, name, parts) => {
  expect(markText(name, queryOf(query))).toEqual(parts);
});
