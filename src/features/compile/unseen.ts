import type { Columns } from "./columns.ts";
import { PLACED, stepOf, UNSEEN } from "./layout.ts";
import { Sheet } from "./sheet.ts";

/**
 * Marks what follows from something that the map does not have. An instance with a false `ispresent`
 * takes its bytes in the text, but it is no node.
 */
export function withUnseen(text: string, columns: Columns): Columns {
  if (!text.includes("ispresent")) return columns;
  const sheet = new Sheet(columns);
  const unseenEnd: number[] = [];
  const level = columns.level.map((own, node) => {
    if (!sheet.isRegister(node) && sheet.kind(node) !== "mem") {
      if (sheet.largestEnd(node + 1, sheet.end(node)) !== sheet.bytes(node)) unseenEnd.push(node);
    }
    if (own === PLACED) return own;
    const extent = { size: sheet.bytes(node), span: sheet.extent(node) };
    const step = stepOf(sheet.rule(node), extent);
    const end = sheet.endOffset(sheet.before(node));
    return sheet.offset(node) === ((end + step - 1n) / step) * step ? own : UNSEEN;
  });
  return { ...columns, level, unseenEnd: Uint32Array.from(unseenEnd) };
}
