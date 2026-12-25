import { digitsOf, packed, type Sheet } from "#features/compile";

/** The parts of an entry in the search index. */
const PARTS = 4;
const [NAME, ADDRESS, FIELDS] = [0, 2, 3];

export interface Query {
  readonly terms: readonly string[];
  /** All terms together, as in a full name. */
  readonly whole: string;
  /** The digits to look for if the text can be an address, or empty. */
  readonly digits: string;
}

export interface Hits {
  /** The registers that match, by address. */
  readonly nodes: Uint32Array;
  /** For each of them, 1 if one of its fields matches. */
  readonly hasField: Uint8Array;
  /** The register that Enter opens, as a place in `nodes`, or -1. */
  readonly best: number;
}

export function queryOf(text: string): Query {
  const terms = text.split(/\s+/u).map(packed).filter(Boolean);
  const [first = ""] = terms;
  const digits = /^(?:0x)?([\da-f]+)$/u.exec(first)?.[1] ?? "";
  const isAddress = terms.length === 1 && (first.length >= 4 || /\d/u.test(first));
  return { terms, whole: terms.join(""), digits: isAddress ? digits : "" };
}

/** Marks each entry of the index that contains `term`. */
function markEntries(sheet: Sheet, term: string, found: Uint8Array) {
  const { search, searchParts } = sheet.index;
  let entry = 0;
  let at = search.indexOf(term);
  while (at >= 0) {
    while ((searchParts[(entry + 1) * PARTS] ?? Infinity) <= at) entry += 1;
    found[entry] = (found[entry] ?? 0) + 1;
    at = search.indexOf(term, searchParts[(entry + 1) * PARTS]);
  }
}

function rankOf(name: string, address: string, hasField: boolean, query: Query) {
  const { terms, digits, whole } = query;
  if (digits && address.includes(digits)) {
    if (address === digits) return 0;
    if (address.slice(-4) === digits) return 1;
    return address.startsWith(digits) ? 2 : 3;
  }
  if (name === whole) return 4;
  if (name.startsWith(whole)) return 5;
  if (terms.every((term) => name.includes(term))) return 6;
  return hasField ? 7 : 8;
}

/** Finds registers by name, field, address or folder. */
export function find(sheet: Sheet, query: Query): Hits {
  const { search, searchNode, searchParts } = sheet.index;
  const found = new Uint8Array(searchNode.length);
  for (const term of query.terms) markEntries(sheet, term, found);
  const needed = query.terms.length;
  if (query.digits && query.digits !== query.terms[0]) markEntries(sheet, query.digits, found);

  const part = (entry: number, index: number) => {
    const at = entry * PARTS + index;
    return search.slice(searchParts[at], (searchParts[at + 1] ?? 0) - 1);
  };

  const nodes = new Uint32Array(searchNode.length);
  const hasField = new Uint8Array(searchNode.length);
  let [count, best, bestRank] = [0, -1, Infinity];
  for (const [entry, node] of searchNode.entries()) {
    if ((found[entry] ?? 0) < needed) continue;
    const fields = part(entry, FIELDS);
    const isField = query.terms.some((term) => fields.includes(term));
    nodes[count] = node;
    hasField[count] = Number(isField);
    if (bestRank > 0) {
      const rank = rankOf(part(entry, NAME), part(entry, ADDRESS), isField, query);
      if (rank < bestRank) [best, bestRank] = [count, rank];
    }
    count += 1;
  }
  return { nodes: nodes.subarray(0, count), hasField: hasField.subarray(0, count), best };
}

/** The field of a register that a query means: an exact name, then all words, then any word. */
export function matchingField(names: readonly string[], { terms, whole }: Query) {
  if (terms.length === 0) return -1;
  const fields = names.map(packed);
  const rules = [
    (name: string) => name === whole,
    (name: string) => terms.every((term) => name.includes(term)),
    (name: string) => terms.some((term) => name.includes(term)),
  ];
  for (const rule of rules) {
    const index = fields.findIndex(rule);
    if (index >= 0) return index;
  }
  return -1;
}

/** The field that Enter goes to, or -1 if the register itself matches. */
export function fieldToOpen(sheet: Sheet, node: number, query: Query) {
  const address = digitsOf(sheet.address(node)).toLowerCase();
  if (query.digits && address.includes(query.digits)) return -1;
  const name = packed(sheet.name(node));
  if (query.terms.every((term) => name.includes(term))) return -1;
  return matchingField(
    sheet.fields(node).map((field) => field.name),
    query,
  );
}

export function matchesField(name: string, { terms }: Query) {
  const field = packed(name);
  return terms.some((term) => field.includes(term));
}

/** The pieces of a text. Each second one is a match. */
export type Marked = readonly string[];

function cut(text: string, from: number, to: number): Marked {
  return to > from ? [text.slice(0, from), text.slice(from, to), text.slice(to)] : [text];
}

/** Marks the query, or else each of its words. As in a search, spaces, `_` and `/` do not count. */
export function markText(text: string, { terms, whole }: Query): Marked {
  if (terms.length === 0) return [text];
  const letters = Array.from(text, (_, place) => ({ place, letter: packed(text[place] ?? "") }));
  const kept = letters.filter(({ letter }) => letter !== "");
  const name = kept.map(({ letter }) => letter).join("");
  const words = (name.includes(whole) ? [whole] : terms).filter((word) => name.includes(word));
  const matches = words.map((word) => {
    const at = name.indexOf(word);
    return [kept[at]?.place ?? 0, (kept[at + word.length - 1]?.place ?? 0) + 1] as const;
  });
  const parts: string[] = [];
  let end = 0;
  for (const [from, to] of matches.toSorted(([a], [b]) => a - b)) {
    if (to <= end) continue;
    parts.push(text.slice(end, Math.max(from, end)), text.slice(Math.max(from, end), to));
    end = to;
  }
  return [...parts, text.slice(end)];
}

/** Marks digits in `0x2021_` and `0110`. A match can start in the first part and end in the second. */
export function markAddress(
  [prefix, offset]: readonly [string, string],
  { digits }: Query,
): readonly [Marked, Marked] {
  const address = (prefix.slice(2, -1) + offset).toLowerCase();
  const split = address.length - offset.length;
  const at = address.endsWith(digits) && digits.length === 4 ? split : address.indexOf(digits);
  if (digits === "" || at < 0) return [[prefix], [offset]];
  const end = at + digits.length;
  return [
    cut(prefix, at + 2, Math.min(end, split) + 2),
    cut(offset, Math.max(at, split) - split, end - split),
  ];
}
