import type { EnumTypeValue } from "@lomzem/rdl";
import { Strings } from "./strings.ts";

/** Holds each enum once, in the same way as the texts. A place counts from 1. */
class Enums {
  readonly #places = new Map<string, number>();
  readonly #starts = [0];
  readonly #names: number[] = [];
  readonly #values: number[] = [];

  place({ name, members }: EnumTypeValue, strings: Strings) {
    const key = JSON.stringify([name, members.map((one) => [one.name, one.value.toString()])]);
    const placed = this.#places.get(key);
    if (placed !== undefined) return placed;
    for (const member of members) {
      this.#names.push(strings.place(member.name));
      this.#values.push(strings.place(member.value.toString()));
    }
    this.#starts.push(this.#names.length);
    this.#places.set(key, this.#places.size + 1);
    return this.#places.size;
  }

  finish() {
    return {
      enumStart: Uint32Array.from(this.#starts),
      memberNameId: Uint32Array.from(this.#names),
      memberValueId: Uint32Array.from(this.#values),
    };
  }
}

/** What the rows refer to by numbers. It only grows, so the numbers of kept rows stay right. */
export class Vocabulary {
  readonly #strings = new Strings();
  readonly #enums = new Enums();

  text(text: string) {
    return this.#strings.place(text);
  }

  at(id: number) {
    return this.#strings.at(id);
  }

  enumeration(type: EnumTypeValue) {
    return this.#enums.place(type, this.#strings);
  }

  get size() {
    return this.#strings.size;
  }

  finish() {
    return { ...this.#strings.finish(), ...this.#enums.finish() };
  }
}
