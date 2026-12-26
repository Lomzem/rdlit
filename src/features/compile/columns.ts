import type { Note } from "./differences.ts";
import type { EnumUses, SizedEnum } from "./enum-uses.ts";
import type { Hint } from "./hints.ts";

/** What a row of the map stands for. The numbers are the values in `Columns.kind`. */
export const KINDS = ["reg", "regfile", "addrmap", "mem"] as const;
export type Kind = (typeof KINDS)[number];

/**
 * A whole map in a few buffers, so the Worker can transfer it and the page creates objects only for
 * the rows it shows. Nodes are registers and the containers around them, in the order of the text.
 * A column with the word `Id` holds places in `strings`.
 */
export interface Columns {
  readonly strings: string;
  readonly stringEnds: Uint32Array;

  readonly kind: Uint8Array;
  /** The container, or -1. */
  readonly parent: Int32Array;
  /** The first node after everything inside this node. */
  readonly end: Uint32Array;
  readonly nameId: Uint32Array;
  readonly address: BigUint64Array;
  readonly stride: BigUint64Array;
  /** The bytes of one element. */
  readonly bytes: BigUint64Array;
  /** What `systemrdl-compiler` adds to the address and to the stride. */
  readonly addressShift: BigInt64Array;
  readonly strideShift: BigInt64Array;
  /** The nodes that `systemrdl-compiler` puts elsewhere, each or in some elements. */
  readonly shiftedNode: Uint32Array;
  /** What else it does with some fields. */
  readonly notes: readonly Note[];
  readonly hints: readonly Hint[];
  /** All that the text declares, in its order. */
  readonly enums: readonly SizedEnum[];
  readonly enumUses: readonly EnumUses[];
  readonly count: Uint32Array;
  /** `[8]`, or empty for one instance. */
  readonly dimensionsId: Uint32Array;
  /** The bits of a register, or of an entry of a memory. */
  readonly width: Uint32Array;
  /** 1 if the text counts the bits of this register from the most significant one. */
  readonly msb0: Uint8Array;
  /**
   * The folder of a register. A container has 1 if the map shows its registers in folders, so it
   * has no row of its own.
   */
  readonly folderId: Uint32Array;
  readonly flat: Uint8Array;
  /** The fields of node `n` start at `fieldStart[n]` and end at `fieldStart[n + 1]`. */
  readonly fieldStart: Uint32Array;
  /** The properties that the text sets: name, value, name, value, with `SEPARATOR` between them. */
  readonly nodeSettingsId: Uint32Array;
  /** The properties that a register has beside its type, as `fieldOwnId` has them. */
  readonly nodeOwnId: Uint32Array;
  /** How many assignments from outside go with a node or a field when the user deletes it. */
  readonly nodeAssigned: Uint32Array;
  readonly fieldAssigned: Uint32Array;
  /** The name of a type that stands alone. Empty for an inline one. */
  readonly typeNameId: Uint32Array;
  /** `PLACED` if the text gives the address, or `UNSEEN`. Else the level of what the address is a multiple of. */
  readonly level: Uint8Array;
  /** 1 if the text gives the stride. Else it is the size of an element. */
  readonly isStrided: Uint8Array;
  /** What the address is a multiple of if the text does not give it: a number, and one of `FITS`. */
  readonly unit: Uint32Array;
  readonly fit: Uint8Array;
  /** The containers whose size follows from something that the map does not have. */
  readonly unseenEnd: Uint32Array;
  /** What the offsets in a container are a multiple of, and those at the top. */
  readonly alignment: Uint32Array;
  readonly topAlignment: number;
  /** Whether only maps can be at the top, each for a bus of its own. */
  readonly isBridge: boolean;
  /** The bits of a new register at the top, then in each node. Empty if they are 32 everywhere. */
  readonly newWidth: Uint32Array;

  readonly fieldNameId: Uint32Array;
  /** Both count from the least significant bit, also in a register with `msb0`. */
  readonly msb: Uint32Array;
  readonly lsb: Uint32Array;
  readonly fieldAccess: Uint8Array;
  readonly softwareId: Uint32Array;
  readonly hardwareId: Uint32Array;
  /** Decimal digits, or empty without a known reset. */
  readonly resetId: Uint32Array;
  readonly fieldSettingsId: Uint32Array;
  readonly fieldTypeNameId: Uint32Array;
  /**
   * The properties that are not in the type: `reset` for a value at the instance, and `reset@120` for
   * an assignment to it that starts at this place of the text. `SEPARATOR` stands between them.
   */
  readonly fieldOwnId: Uint32Array;
  /** The signal or the field that gives the reset, or empty. */
  readonly resetSourceId: Uint32Array;
  /** The enum of the field plus one, or 0. */
  readonly enumeration: Uint32Array;
  /** 1 if the text says where the field is. Else it stands behind the field before it. */
  readonly isRanged: Uint8Array;
  readonly enumStart: Uint32Array;
  readonly memberNameId: Uint32Array;
  readonly memberValueId: Uint32Array;

  /** The parts of the text that declare a node or a field, in the order of their starts. */
  readonly spanFrom: Uint32Array;
  readonly spanTo: Uint32Array;
  /** The smallest span around this one, or -1. */
  readonly spanParent: Int32Array;
  readonly spanNode: Uint32Array;
  /** A place in the field columns, or -1. */
  readonly spanField: Int32Array;
  readonly nodeFrom: Uint32Array;
  readonly nodeTo: Uint32Array;
  readonly typeFrom: Uint32Array;
  readonly typeTo: Uint32Array;
  readonly fieldFrom: Uint32Array;
  readonly fieldTo: Uint32Array;
  readonly fieldTypeFrom: Uint32Array;
  readonly fieldTypeTo: Uint32Array;

  /**
   * One entry for each register, in the order of the addresses: name, folder, address digits, then
   * the fields, each without case, spaces, `_` and `/`. `BREAK` ends each part.
   */
  readonly search: string;
  readonly searchNode: Uint32Array;
  /** The starts of the name, folder, digits and fields of entry `i`, from `4 * i`, and the end. */
  readonly searchParts: Uint32Array;
}

export const BREAK = "\n";
export const SEPARATOR = "\0";

export function packed(text: string) {
  return text.toLowerCase().replaceAll(/[\s_/]/gu, "");
}

/** At least eight digits, so that `0x2021_0110` has a prefix and an offset. */
export function digitsOf(address: bigint) {
  return address.toString(16).toUpperCase().padStart(8, "0");
}
