import type { Diagnostic, EditError } from "@lomzem/rdl";
import type { MapEdit } from "./edits.ts";

const NOT_VALID = "Not valid here";
const NOT_WRITTEN = "Not in source";
const USED = "Used elsewhere";
const NOT_ALIGNED = "Not aligned";
const TWICE = "Set twice";

/** What the library has against a command, by its code. */
const COMMANDS: Readonly<Record<string, string>> = {
  "ambiguous-target": TWICE,
  "analysis-required": "Errors in source",
  "comment-intersection": "Comment inside",
  "conflicting-edits": "Same place twice",
  "incomplete-rename": USED,
  "invalid-anchor": NOT_WRITTEN,
  "invalid-expression": NOT_WRITTEN,
  "invalid-target": NOT_WRITTEN,
  "missing-target": NOT_WRITTEN,
  "no-declaration-place": "No place for folder",
  "read-only": "Read only",
  "rename-capture": "Name in use",
  "stale-candidate": "Source changed",
  "stale-target": "Source changed",
  "uncertain-target": NOT_WRITTEN,
  "unsupported-transformation": NOT_WRITTEN,
  "used-before-declaration": "No place for folder",
};

/** The errors that an edit can cause in the text, by the code of the library. */
const ERRORS: Readonly<Record<string, string>> = {
  "address.alignment": NOT_ALIGNED,
  "address.conflict": NOT_ALIGNED,
  "address.range": "Max 64 bits",
  "alias.fields": "Differs from alias",
  "alias.property": "Differs from alias",
  "alias.storage": "Differs from alias",
  "alias.target": USED,
  "alias.width": "Differs from alias",
  "array.stride": "Elements overlap",
  "bridge.invalid": "Bridge needs two maps",
  "component.empty": "Last one here",
  "component.bits": "Too wide",
  "component.width": "Width set elsewhere",
  "counter.width": "Outside field width",
  "dynamic.order": "Used above",
  "enum.width": "Enum too wide",
  "expression.name": USED,
  "expression.nonconstant": "Not a constant",
  "field.bit-order": "Other bit order",
  "field.bounds": "Outside register",
  "field.hw-access": "Needs hw = w",
  "field.maskwidth": "Mask has other width",
  "field.read-access": "Needs sw = r",
  "field.reset": "Reset too wide",
  "field.singlepulse": "singlepulse needs 1 bit, reset 0",
  "field.unread": "Never read",
  "field.write-access": "Needs sw = w",
  "interrupt.modifier": "Needs intr",
  "layout.alignment": NOT_ALIGNED,
  "memory.bounds": "Outside memory",
  "memory.fieldwidth": "Wider than mem",
  "memory.regwidth": "Wider than mem",
  "memory.sideeffect": "Side effect in mem",
  "memory.stride": "Elements overlap",
  "name.before-declaration": "Used above",
  "name.duplicate": "Name in use",
  "parameter.collision": "Name in use",
  "property.component": "Not for this type",
  "property.duplicate": TWICE,
  "property.dynamic": "Only in its type",
  "property.exclusive": "Excludes another property",
  "property.external": "Needs external",
  "property.type": "Not a value for this",
  "reference.absent": USED,
  "reference.index": USED,
  "reference.missing": USED,
  "reference.property": USED,
  "reference.type": USED,
  "reference.width": "Reference has other width",
  "register.accesswidth": "accesswidth not possible",
  "register.width": "Width not possible",
  "resource.instances": "File too large",
  "syntax.reserved-word": "Reserved word",
  "top.absent": "Last one here",
  "top.missing": "Last one here",
  "udp.componentwidth": "Too wide",
};

/** What an edit is for, or what it brings. */
function nameIn(edit: MapEdit) {
  if (edit.kind === "restore") return edit.component.instance?.replace(/^\\/u, "");
  return edit.kind === "addField" || edit.kind === "addRegister" ? edit.name : edit.at.name;
}

function namesIn(message: string) {
  return [...message.matchAll(/'([^']+)'/gu)].map(([, name = ""]) => name);
}

/** The words of the library are for a programmer, so none of them goes to the page. */
export function commandRefusal({ code }: EditError, edits: readonly MapEdit[]): string {
  if (code !== "invalid-command") return COMMANDS[code] ?? NOT_VALID;
  return edits.some(({ kind }) => kind === "name") ? "Reserved word" : NOT_VALID;
}

/** The same for an error that the changed text would have. */
export function errorRefusal({ code, message }: Diagnostic, edits: readonly MapEdit[]): string {
  const names = namesIn(message);
  if (code.endsWith(".overlap")) {
    const own = new Set(edits.map(nameIn));
    const other = names.find((name) => !own.has(name));
    return other === undefined ? "In use" : `Overlaps ${other}`;
  }
  // One code, and two reasons: a write-once access of the hardware is never possible.
  const isOnce = edits.some(
    (edit) =>
      edit.kind === "property" &&
      edit.property === "hw" &&
      typeof edit.value === "object" &&
      "word" in edit.value &&
      edit.value.word.endsWith("w1"),
  );
  if (code === "field.hw-access" && isOnce) return "Not for hw";
  if (code === "property.exclusive" && names.length === 2) return names.join(" excludes ");
  return ERRORS[code] ?? NOT_VALID;
}
