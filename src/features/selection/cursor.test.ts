import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import { startCompiler, type Compiler } from "#features/compile";
import { documentOf } from "../../../tests/support/document.ts";
import { nodeNamed, nodesOf } from "../../../tests/support/sheet.ts";
import { HeldWorker } from "../../../tests/support/held-worker.ts";
import { Cursor } from "./cursor.ts";

const scope = Effect.runSync(Scope.make());
beforeAll(() => HeldWorker.install());
afterAll(async () => {
  HeldWorker.remove();
  await Effect.runPromise(Scope.close(scope, Exit.void));
});

const BODY = "{ field { sw = rw; } low[4]; field { sw = rw; } high[4]; }";

async function openText(text: string) {
  const document = await Effect.runPromise(documentOf(text).pipe(Scope.provide(scope)));
  const cursor = new Cursor(document, () => compiler);
  const compiler: Compiler = Effect.runSync(
    startCompiler(document, () => undefined).pipe(Scope.provide(scope)),
  );
  const worker = HeldWorker.current;
  const compile = async (): Promise<void> => {
    await worker?.answer();
    await Bun.sleep(0);
    if (worker?.isBusy) await compile();
  };
  await compile();
  const insert = (before: string, added: string) => {
    const from = document.text().indexOf(before);
    document.edit([{ from, to: from, insert: added }]);
    return from;
  };
  const place = (part: string) => document.text().indexOf(part);
  const node = (name: string) => {
    const { sheet } = compiler.compiled();
    return sheet ? nodeNamed(sheet, name) : -1;
  };
  const nodes = (name: string) => {
    const { sheet } = compiler.compiled();
    return sheet ? nodesOf(sheet).filter((one) => sheet.name(one) === name) : [];
  };
  const selected = () => {
    const { sheet } = compiler.compiled();
    const found = cursor.selected;
    if (!sheet || !found) return undefined;
    const { name } = sheet.fields(found.node)[found.field] ?? {};
    return name ? `${sheet.name(found.node)}.${name}` : sheet.name(found.node);
  };
  const cut = (from: string, to: string) => {
    document.edit([{ from: place(from), to: place(to), insert: "" }]);
  };
  return { document, cursor, compile, insert, cut, place, node, nodes, selected };
}

test("the selection stays on its field while its register gets a new name and a new place", async () => {
  const { cursor, compile, insert, node, selected } = await openText(
    `addrmap top { reg ${BODY} A; reg ${BODY} B; };`,
  );
  cursor.select({ node: node("B"), field: 0 });
  const before = selected();
  insert("reg", `reg ${BODY} FIRST; `);
  insert("B;", "NEW_");
  expect(selected()).toBe(before);
  await compile();
  expect(selected()).toBe(before?.replace("B", "NEW_B"));
});

test("a caret in a new register selects nothing until the map has it, also next to another one", async () => {
  const { cursor, compile, insert, node, selected } = await openText(
    `addrmap top {reg ${BODY} A;reg ${BODY} B;};`,
  );
  cursor.select({ node: node("A"), field: -1 });
  const at = insert(`reg ${BODY} B`, `reg ${BODY} C;`);
  cursor.selectAt(at + 4);
  expect(selected()).toBe("A");
  await compile();
  cursor.selectAt(at + 4);
  expect(selected()).toBe("C");
});

test("a caret in a shared type keeps the use that is selected, and a caret at a use selects that one", async () => {
  const { cursor, node, place, selected } = await openText(
    `reg shared ${BODY}; addrmap top { shared A; shared B; };`,
  );
  cursor.select({ node: node("B"), field: -1 });
  cursor.selectAt(place("high"));
  expect(selected()).toBe("B.high");
  cursor.selectAt(place("shared A"));
  expect(selected()).toBe("A");
});

test("the use of a shared container that has the selection keeps it in each new map", async () => {
  const { cursor, compile, insert, nodes } = await openText(
    `regfile shared { reg ${BODY} A; }; addrmap top { shared first; shared second; };`,
  );
  const [, second = -1] = nodes("A");
  cursor.select({ node: second, field: 1 });
  insert("addrmap", `addrmap other { reg ${BODY} B; };\n`);
  await compile();
  expect(cursor.selected).toEqual({ node: nodes("A")[1] ?? -1, field: 1 });
});

test("a register stays selected while an edit cuts its start, and after undo", async () => {
  const { document, cursor, compile, cut, node, selected } = await openText(
    `addrmap top { reg ${BODY} A; reg { field {} first; field {} last; } B; };`,
  );
  cursor.select({ node: node("B"), field: 0 });
  const [start, field] = [cursor.position, selected()];
  cut("A;", "first;");
  expect(selected()).toBe(field);
  await compile();
  expect(selected()).toBe(field);
  document.undo();
  expect(selected()).toBe(field);
  await compile();
  cursor.renew();
  expect([selected(), cursor.position]).toEqual([field, start]);
});

test("a register without its text is not selected any more", async () => {
  const { document, cursor, node, selected } = await openText(
    `addrmap top { reg ${BODY} A; reg ${BODY} B; };`,
  );
  cursor.select({ node: node("B"), field: -1 });
  const from = document.text().indexOf(`reg ${BODY} B;`);
  document.edit([{ from, to: document.length() - 3, insert: "" }]);
  expect(selected()).toBeUndefined();
});
