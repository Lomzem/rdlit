import type { ComparisonColumns } from "./compare.ts";
import { LABELS, LONE } from "./drafts.ts";
import { FOLDER, type NamedField, type Revert } from "./edits.ts";
import { Layout, type Run } from "./layout.ts";
import { timesText, type Declaration, type Shared, type Sheet } from "./sheet.ts";
import { othersIn, textAt, type Part } from "./strings.ts";

/** The numbers of the two maps in the Worker. */
export interface Compared {
  readonly map: number;
  readonly base: number;
}

/** An edit that takes a difference back, once the page finds the declaration in the text. */
export interface Reverting {
  readonly declaration: Declaration;
  readonly edit: Omit<Revert, "at">;
  /** What else it changes: `queue_t × 12` for a type, or `+ Q1, Q2` for what follows a register. */
  readonly also: readonly Part[];
}

function alsoOf({ type, uses }: Shared, names: readonly string[]): readonly Part[] {
  const count = { text: `${type && " "}${timesText("", uses.length)}`, isName: false };
  const shared = uses.length < 2 ? [] : [...(type ? [{ text: type, isName: true }] : []), count];
  const isBoth = shared.length > 0 && names.length > 0;
  return [...shared, ...(isBoth ? [{ text: " ", isName: false }] : []), ...othersIn(names)];
}

/** The ways back from the differences between two maps, each with all registers that it changes. */
export class Reverts {
  readonly #before: Sheet;
  readonly #after: Sheet;
  readonly #columns: ComparisonColumns;
  readonly #compared: Compared;
  /** The row of each node of the current map that has one. */
  readonly #rows: ReadonlyMap<number, number>;

  constructor(
    { before, after }: { readonly before: Sheet; readonly after: Sheet },
    columns: ComparisonColumns,
    rows: ReadonlyMap<number, number>,
    compared: Compared,
  ) {
    this.#before = before;
    this.#after = after;
    this.#columns = columns;
    this.#rows = rows;
    this.#compared = compared;
  }

  #label(at: number) {
    return textAt(this.#columns, this.#columns.labelId[at]);
  }

  /** A lost register comes back beside one that was next to it. */
  #neighbour(before: number) {
    const around = this.#before.membersOf(this.#before.parent(before));
    const at = around.indexOf(before);
    const nearest = [...around.slice(0, at).toReversed(), ...around.slice(at + 1)];
    const places = new Map(nearest.map((node, index) => [this.#before.path(node), index]));
    const [inside] = nearest;
    if (inside === undefined) return -1;
    let [found, best] = [-1, nearest.length];
    for (let node = 0; node < this.#after.size; node += 1) {
      const place = places.get(this.#after.path(node)) ?? best;
      if (place < best) [found, best] = [node, place];
    }
    return found;
  }

  /** Where the edit goes. The map of the whole file and a signal have no node. */
  #declaration(row: number, at: number): Declaration | undefined {
    const { rowBefore, rowAfter, fieldAfter } = this.#columns;
    const [before, after] = [rowBefore[row] ?? -1, rowAfter[row] ?? -1];
    const isLost = this.#label(at) === LONE.removed && after < 0 && before >= 0;
    const node = isLost ? this.#neighbour(before) : after;
    return node < 0 ? undefined : { node, field: fieldAfter[at] ?? -1 };
  }

  /** The same node in the older map, or -1. */
  #older(node: number) {
    return this.#columns.rowBefore[this.#rows.get(node) ?? -1] ?? -1;
  }

  #differencesOf(node: number) {
    const row = this.#rows.get(node) ?? -1;
    const { rowStart } = this.#columns;
    const start = rowStart[row] ?? 0;
    return Array.from({ length: (rowStart[row + 1] ?? start) - start }, (_, at) => start + at);
  }

  #isAdded(node: number): boolean {
    if (node < 0) return false;
    const row = this.#rows.get(node);
    const isOwn = row !== undefined && (this.#columns.rowBefore[row] ?? -1) < 0;
    return isOwn || this.#isAdded(this.#after.parent(node));
  }

  /** Whether another use of a type loses the same difference, or has no value to go back to. */
  #isSame({ node, field }: Declaration, at: number) {
    if (this.#isAdded(node)) return true;
    const { labelId, oldId, nowId, fieldAfter, fieldBefore } = this.#columns;
    const own = this.#differencesOf(node).filter((other) => fieldAfter[other] === field);
    if (field >= 0 && own.some((other) => (fieldBefore[other] ?? -1) < 0)) return true;
    return own.some((other) =>
      [labelId, oldId, nowId].every((column) => column[other] === column[at]),
    );
  }

  /** The declarations that the edit changes, for a value of a type all its uses. */
  #usesOf(declaration: Declaration, at: number): Shared {
    const { fieldBefore, propertyId, oldId, nowId } = this.#columns;
    const property = textAt(this.#columns, propertyId[at]);
    const { node, field } = declaration;
    // A lost field comes back in the type of its register, and a lost register beside another one.
    const isLostField = this.#label(at) === LONE.removed && (fieldBefore[at] ?? -1) >= 0;
    if (property === "" && !isLostField) return this.#after.sharedBy(declaration, "name");
    const isNamed = this.#after.typeSpan(node).from !== this.#after.span(node).from;
    if (property === FOLDER && isNamed) return { type: "", uses: [declaration] };
    const [to, from] = [textAt(this.#columns, oldId[at]), textAt(this.#columns, nowId[at])];
    return this.#after.sharedBy(
      { node, field: isLostField ? -1 : field },
      property,
      property === "sw" ? { from, to } : undefined,
    );
  }

  /** Whether the difference moves a node, or is a whole one. Then the ones behind it can move. */
  #isPlace(at: number) {
    const { fieldBefore, fieldAfter } = this.#columns;
    const isLone = this.#label(at) === LONE.removed || this.#label(at) === LONE.added;
    const isOfField = (fieldBefore[at] ?? -1) >= 0 || (fieldAfter[at] ?? -1) >= 0;
    return this.#label(at) === LABELS.address || (isLone && !isOfField);
  }

  #has(node: number, label: string) {
    return this.#differencesOf(node).some((at) => this.#label(at) === label);
  }

  /** The nodes that have a difference in their address. What is in one without a row stands for it. */
  #movedIn(nodes: readonly number[]): readonly number[] {
    return nodes.flatMap((node) => {
      if (this.#has(node, LABELS.address)) return [node];
      return this.#after.isFlat(node) ? this.#movedIn(this.#after.membersOf(node)) : [];
    });
  }

  #followersOf(node: number) {
    return this.#movedIn(this.#after.followersOf(node));
  }

  #nodesOf({ first, last }: Run) {
    const nodes: number[] = [];
    for (let node = first; node <= last; node = this.#after.end(node)) nodes.push(node);
    return nodes;
  }

  /** What gets its older place back if a node and its other uses do. */
  #movedBack(node: number, uses: ReadonlySet<number>): readonly number[] {
    const older = this.#before.offset(this.#older(node));
    const offsets = new Map([...uses].map((use) => [use, older]));
    const layout = new Layout(this.#after, { offsets });
    const isBack = (other: number) =>
      layout.address(other) === this.#before.address(this.#older(other));
    return [
      ...this.#movedIn(layout.runs.flatMap((run) => this.#nodesOf(run))).filter(isBack),
      ...[...layout.stretched].filter((array) => this.#has(array, LABELS.stride)),
    ];
  }

  /** The arrays around a node whose stride follows from what is in them. */
  #stretchedBy(node: number): readonly number[] {
    const around = this.#after.parent(node);
    if (around < 0 || !this.#has(around, LABELS.stride)) return [];
    return [around, ...this.#followersOf(around), ...this.#stretchedBy(around)];
  }

  /** The fields that move with one, because the text has their bits only behind it. */
  #fieldsWith(declaration: Declaration, at: number): readonly string[] {
    const { node, field } = declaration;
    const from = this.#columns.fieldBefore[at] ?? -1;
    if (this.#label(at) !== LABELS.bits || field < 0 || from < 0) return [];
    const old = this.#before.field(this.#older(node), from);
    const now = this.#after.field(node, field);
    if (old.msb === now.msb) return [];
    const { fieldAfter } = this.#columns;
    const moved = new Set(
      this.#differencesOf(node)
        .filter((other) => this.#label(other) === LABELS.bits)
        .map((other) => fieldAfter[other]),
    );
    return this.#after
      .fieldsBehind(declaration)
      .filter((index) => moved.has(index))
      .map((index) => this.#after.nameOf({ node, field: index }));
  }

  /** The field that comes back, if the difference is a lost one. */
  #lostField(row: number, at: number) {
    const { rowBefore, fieldBefore, fieldAfter } = this.#columns;
    const from = fieldBefore[at] ?? -1;
    if (from < 0 || (fieldAfter[at] ?? -1) >= 0) return undefined;
    return this.#before.nameOf({ node: rowBefore[row] ?? -1, field: from });
  }

  /** The field that has the difference in each use, with the ones that move with it. */
  #fieldsIn(uses: readonly Declaration[], lost: string | undefined, moved: readonly string[]) {
    return uses.flatMap((use): readonly NamedField[] => {
      const own = use.field < 0 ? lost : this.#after.nameOf(use);
      const names = own === undefined ? moved : [own, ...moved];
      return names.map((name) => ({ node: use.node, name }));
    });
  }

  /** The other nodes that move with one and its other uses. */
  #movedWith(node: number, uses: ReadonlySet<number>, at: number): readonly number[] {
    if (!this.#isPlace(at)) return [];
    const others =
      this.#label(at) === LABELS.address
        ? this.#movedBack(node, uses)
        : [...uses].flatMap((use) => [...this.#followersOf(use), ...this.#stretchedBy(use)]);
    return [...new Set(others)].filter((other) => !uses.has(other)).toSorted((a, b) => a - b);
  }

  has(at: number) {
    const { canRevert, canRevertAlone } = this.#columns;
    return canRevert[at] === 1 || canRevertAlone[at] === 1;
  }

  /** The way back from the difference at this place of the columns, if there is one. */
  of(row: number, difference: number): Reverting | undefined {
    const { rowStart, canRevert, canRevertAlone } = this.#columns;
    const at = (rowStart[row] ?? 0) + difference;
    const declaration = this.has(at) ? this.#declaration(row, at) : undefined;
    if (!declaration) return undefined;
    const shared = this.#usesOf(declaration, at);
    const isAlone =
      canRevertAlone[at] === 1 &&
      (canRevert[at] === 0 || !shared.uses.every((use) => this.#isSame(use, at)));
    const uses = isAlone ? [declaration] : shared.uses;
    const own = new Set(uses.map(({ node }) => node));
    const followers = isAlone ? [] : this.#movedWith(declaration.node, own, at);
    const fields = this.#fieldsWith(declaration, at);
    const names = [...fields, ...followers.map((node) => this.#after.name(node))];
    return {
      declaration,
      edit: {
        kind: "revert",
        ...this.#compared,
        row,
        difference,
        isAlone,
        nodes: [...own, ...followers],
        fields: this.#fieldsIn(uses, this.#lostField(row, at), fields),
      },
      also: alsoOf({ type: shared.type, uses }, names),
    };
  }
}
