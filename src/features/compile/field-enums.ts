import type { EnumContent } from "./edits.ts";
import type { EnumFacts } from "./enum-facts.ts";
import type { Declaration, Sheet } from "./sheet.ts";

/** What the text says about the enums of one field. It stays true for its own map. */
export class FieldEnums {
  readonly #facts: EnumFacts;

  constructor(
    readonly sheet: Sheet,
    readonly at: Declaration,
    facts: EnumFacts,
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
    const width = this.sheet.leastWidth(this.sheet.sharedBy(this.at, "encode").uses);
    return this.#facts.choices.filter(({ bits }) => bits <= width).map(({ name }) => name);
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
    const places = new Set(changed.flatMap(({ name }) => resets.get(name) ?? []));
    return [...places]
      .toSorted((one, other) => one - other)
      .map((place) => this.sheet.fieldAt(place));
  }
}
