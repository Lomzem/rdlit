/** What a row of the map stands for. The numbers are the values in `Columns.kind`. */
export const KINDS = ["reg", "regfile", "addrmap", "mem"] as const;
export type Kind = (typeof KINDS)[number];

/** How software reaches a field. The numbers are the values in `Columns.fieldAccess`. */
export const ACCESSES = ["readWrite", "read", "write", "clear", "none"] as const;
export type Access = (typeof ACCESSES)[number];

/** The effect of a write as software people write it. The keys are the words of the language. */
export const WRITE_CODES: Readonly<Record<string, string>> = {
  woclr: "w1c",
  woset: "w1s",
  wot: "w1t",
  wzc: "w0c",
  wzs: "w0s",
  wzt: "w0t",
  wclr: "wc",
  wset: "ws",
};

/** How the bits of a field with this access code look. */
export function accessOf(code: string): Access {
  if (code === "na") return "none";
  if (code === "r") return "read";
  if (code === "w1c") return "clear";
  return code === "w" || code === "w1" ? "write" : "readWrite";
}

/** The value of `sw` below an access code. */
export function baseCode(code: string) {
  return Object.values(WRITE_CODES).includes(code) ? "rw" : code;
}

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
  readonly count: Uint32Array;
  /** `[8]`, or empty for one instance. */
  readonly dimensionsId: Uint32Array;
  readonly width: Uint32Array;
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
  /** The name of a type that stands alone. Empty for an inline one. */
  readonly typeNameId: Uint32Array;

  readonly fieldNameId: Uint32Array;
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
  /** The enum of the field plus one, or 0. */
  readonly enumeration: Uint32Array;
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
