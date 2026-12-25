/** How software reaches a field. The numbers are the values in `Columns.fieldAccess`. */
export const ACCESSES = ["readWrite", "read", "write", "clear", "none"] as const;
export type Access = (typeof ACCESSES)[number];

/** What a write or a read does to a field, in the short names that UVM uses. */
export const WRITE_EFFECTS: Readonly<Record<string, string>> = {
  woclr: "1c",
  woset: "1s",
  wot: "1t",
  wzc: "0c",
  wzs: "0s",
  wzt: "0t",
  wclr: "c",
  wset: "s",
  wuser: "u",
};
export const READ_EFFECTS: Readonly<Record<string, string>> = {
  rclr: "rc",
  rset: "rs",
  ruser: "ru",
};

/** The properties that say what a write or a read does. A declaration has one of each list at most. */
export const EFFECT_PROPERTIES = {
  onwrite: ["onwrite", "woclr", "woset"],
  onread: ["onread", "rclr", "rset"],
} as const;

/** The properties of the language behind an access code. */
export interface Software {
  readonly sw: string;
  readonly onwrite: string | undefined;
  readonly onread: string | undefined;
}

function hasRead({ sw }: Software) {
  return sw.startsWith("r");
}

function hasWrite({ sw }: Software) {
  return sw.includes("w");
}

/** `rw`, `w1c`, or `w1crs` for a field that a one clears and a read sets. */
export function codeOf(software: Software) {
  const { sw, onwrite = "", onread = "" } = software;
  const read = (hasRead(software) && READ_EFFECTS[onread]) || "";
  if (!hasWrite(software)) return read || sw;
  const write = WRITE_EFFECTS[onwrite] ?? "";
  if (write === "" && read === "") return sw;
  const once = sw.endsWith("1") ? sw : "w";
  return (hasRead(software) ? once : `${once}o`) + write + read;
}

const CODES: ReadonlyMap<string, Software> = new Map(
  ["rw", "r", "w", "rw1", "w1", "na"].flatMap((sw) =>
    [undefined, ...Object.keys(WRITE_EFFECTS)].flatMap((onwrite) =>
      [undefined, ...Object.keys(READ_EFFECTS)].flatMap((onread) => {
        const software = { sw, onwrite, onread };
        const isPlain =
          (onwrite === undefined || hasWrite(software)) &&
          (onread === undefined || hasRead(software));
        return isPlain ? [[codeOf(software), software] as const] : [];
      }),
    ),
  ),
);

export function softwareOf(code: string): Software {
  return CODES.get(code) ?? { sw: code, onwrite: undefined, onread: undefined };
}

/** How the bits of a field with this access code look. */
export function accessOf(code: string): Access {
  const software = softwareOf(code);
  if (!hasWrite(software)) return hasRead(software) ? "read" : "none";
  if (software.onwrite === "woclr") return "clear";
  return hasRead(software) ? "readWrite" : "write";
}
