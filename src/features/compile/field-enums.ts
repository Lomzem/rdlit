import type { EnumContent } from "./edits.ts";
import type { EnumFacts } from "./enum-facts.ts";
import type { Declaration, Sheet } from "./sheet.ts";

/** What the text says about the enums of one field. It stays true for its own map. */
export class FieldEnums {
  readonly #facts: EnumFacts;
  #choices: readonly string[] | undefined;
  #resetChoices: EnumFacts["resetChoices"] | undefined;
  #lastReset: { names: string[]; fields: readonly Declaration[] } | undefined;

  constructor(
    readonly sheet: Sheet,
    readonly at: Declaration,
    facts: EnumFacts,
    readonly hasUses = true,
  ) {
    this.#facts = facts;
  }

  /** Whether they belong to this field, also in a newer map. */
  isOf(sheet: Sheet, field: Declaration) {
    const isSame = field.node === this.at.node && field.field === this.at.field;
    if (sheet === this.sheet) return isSame;
    return (
      sheet.around(field) === this.sheet.around(this.at) &&
      sheet.nameOf(field) === this.sheet.nameOf(this.at)
    );
  }

  /** The names of the enums that fit in the field, and in the others that a choice changes with it. */
  get choices(): readonly string[] {
    if (this.#choices) return this.#choices;
    const width = this.sheet.leastWidth(this.sheet.sharedBy(this.at, "encode").uses);
    this.#choices = this.#facts.choices.filter(({ bits }) => bits <= width).map(({ name }) => name);
    return this.#choices;
  }

  get resetChoices() {
    if (this.#resetChoices) return this.#resetChoices;
    const width = this.sheet.leastWidth(this.sheet.sharedBy(this.at, "reset").uses);
    const limit = 1n << BigInt(width);
    this.#resetChoices = this.#facts.resetChoices.filter(
      ({ value }) => value >= 0n && value < limit,
    );
    return this.#resetChoices;
  }

  /** All fields with the same enum, because one definition is for all of them. */
  get uses(): readonly Declaration[] {
    const { uses } = this.#facts;
    return uses.length === 0 ? [this.at] : uses.map((place) => this.sheet.fieldAt(place));
  }

  /** The fields whose reset is a value of the enum that a change replaces. */
  resetsWith(from: EnumContent, to: EnumContent): readonly Declaration[] {
    const { resets } = this.#facts;
    const values = new Map(to.members.map(({ was, value }) => [was, value]));
    const changed = from.members.filter(({ name, value }) => (values.get(name) ?? value) !== value);
    if (changed.length === 0) return [];
    const last = this.#lastReset;
    if (
      last &&
      last.names.length === changed.length &&
      changed.every(({ name }, i) => name === last.names[i])
    ) {
      return last.fields;
    }
    const names = changed.map(({ name }) => name);
    // Each member's places are distinct and in map order. Only a union needs sorting.
    const places =
      names.length === 1 && names[0] !== undefined
        ? (resets.get(names[0]) ?? [])
        : [...new Set(names.flatMap((name) => resets.get(name) ?? []))].toSorted(
            (one, other) => one - other,
          );
    const fields = places.map((place) => this.sheet.fieldAt(place));
    this.#lastReset = { names, fields };
    return fields;
  }
}
