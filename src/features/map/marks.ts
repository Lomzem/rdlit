import type { Access } from "#features/compile";
import { SIGNS } from "./change-marks.ts";

interface Mark {
  readonly label: string;
  /** A sign beside the name of a register, or how its bits look. */
  readonly shows: { readonly sign: string; readonly isBad?: boolean } | { readonly access: Access };
}

/** What the map tells without words. */
export const MARKS: readonly Mark[] = [
  { label: "Changed", shows: { sign: SIGNS.ordinary } },
  { label: "Breaking", shows: { sign: SIGNS.breaking, isBad: true } },
  { label: "Last good version", shows: { sign: "!", isBad: true } },
  { label: "Differs in systemrdl-compiler", shows: { sign: "≠" } },
  { label: "Read only", shows: { access: "read" } },
  { label: "Write only", shows: { access: "write" } },
  { label: "Write one to clear", shows: { access: "clear" } },
];
