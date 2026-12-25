import { expect, test } from "bun:test";
import { Bases, type Base } from "./bases.ts";
import { startReader, type BaseReading, type Reading, type Request } from "./reader.ts";
import { Sheet } from "./sheet.ts";

const FIELD = "field { sw = rw; hw = r; }";

function chip(reset: number) {
  return `addrmap top { reg { ${FIELD} A[8] = ${reset}; } R; };`;
}

function base(reset: number): Base {
  return { name: `${reset}`, text: chip(reset) };
}

/** The page and the Worker with the text of a file. */
function open(reset: number) {
  const { answer } = startReader();
  const bases = new Bases();
  let [sheet, map]: [Sheet | undefined, number | undefined] = [undefined, undefined];
  let number = 0;
  const ask = (request: Request) => answer(structuredClone(request));
  const isReading = (found: ReturnType<typeof ask>): found is Reading => "shown" in found;
  const isBase = (found: ReturnType<typeof ask>): found is BaseReading => "base" in found;

  function read(now: number) {
    number += 1;
    const found = ask({ text: chip(now), number, partial: false, map, bases: bases.ids });
    if (!isReading(found) || !found.shown) return;
    sheet = new Sheet(found.shown.columns);
    map = found.shown.map;
    bases.compare(found.shown, sheet);
  }

  function compareWith(...wanted: readonly Base[]) {
    bases.set(wanted);
    for (let next = bases.ask(); next; next = bases.ask()) {
      const found = ask({ ...next, map, bases: bases.ids });
      if (isBase(found)) bases.receive(found, sheet && map ? { map, sheet } : undefined);
    }
  }

  /** The old and the new reset that the page shows for each of its older texts. */
  function shown() {
    return Array.from(bases.reviewed, ([{ name }, { comparison }]) => {
      const resets = comparison?.size
        ? comparison.row(0).differences.map(({ old, now }) => `${old} ${now}`)
        : [];
      return [name, comparison ? resets.join() : "no comparison"];
    });
  }

  read(reset);
  return { read, compareWith, shown };
}

test("each older text keeps its own comparison when others come and go, and after an edit", () => {
  const { read, compareWith, shown } = open(1);
  const [one, two, three] = [base(1), base(2), base(3)];
  compareWith(two);
  compareWith(two, one, three);
  expect(shown()).toEqual([
    ["2", "0x2 0x1"],
    ["1", ""],
    ["3", "0x3 0x1"],
  ]);
  read(3);
  expect(shown()).toEqual([
    ["2", "0x2 0x3"],
    ["1", "0x1 0x3"],
    ["3", ""],
  ]);
  compareWith(three, two);
  expect(shown()).toEqual([
    ["3", ""],
    ["2", "0x2 0x3"],
  ]);
});
