import { expect, test } from "bun:test";
import { startReader } from "./reader.ts";
import { Sheet } from "./sheet.ts";

function sheetOf(text: string) {
  const request = { text, number: 1, partial: true, map: undefined, bases: [] };
  const answer = startReader().answer(request);
  const shown = "shown" in answer ? answer.shown : undefined;
  return shown && new Sheet(shown.columns);
}

function hintsIn(registers: string, node = 0) {
  return sheetOf(`addrmap top { ${registers} };`)?.hintsOf(node);
}

test.each([
  ["rw", "w", ["A hw = w without we"]],
  ["w1", "w", ["A never read"]],
  ["r", "w", []],
  ["w", "rw", []],
  ["w", "na", ["A never read"]],
  ["w1", "na", ["A never read"]],
  ["rw", "na", []],
])("a field with sw = %s and hw = %s tells what is unusual", (sw, hw, hints) => {
  expect(hintsIn(`reg { field { sw = ${sw}; hw = ${hw}; } A; } R;`)).toEqual(hints);
});

test.each(["we", "wel", "intr", "counter"])(
  "%s tells when the hardware writes one use of a type, and the other one keeps its hint",
  (name) => {
    const type = "reg r_t { field { sw = rw; hw = w; } A; };";
    const both = `${type} r_t R; r_t S; R.A->${name} = true;`;
    expect(hintsIn(both, 0)).toEqual([]);
    expect(hintsIn(both, 1)).toEqual(["A hw = w without we"]);
  },
);

test.each(["intr", "anded", "ored", "xored"])("%s reads a field without another reader", (name) => {
  expect(hintsIn(`reg { field { sw = w; hw = na; ${name}; } A; } R;`)).toEqual([]);
});

test("a hint belongs to the uses of a type that it is true for", () => {
  const type = "reg r_t { field { sw = rw; hw = w; } A; field { sw = w; hw = na; } B; };";
  const both = `${type} r_t R; r_t S; r_t T; R.A->we = true; S.B->sw = rw;`;
  const [inR, inS, inT] = [0, 1, 2].map((node) => hintsIn(both, node));
  expect(inR).toEqual(["B never read"]);
  expect(inS).toEqual(["A hw = w without we"]);
  expect(inT).toEqual(["B never read", "A hw = w without we"]);
});
