import type { Session } from "./session.svelte.ts";

/** In the order of the list of keys. */
export const GROUPS = ["Map", "Fields", "Changes", "Source", "File"] as const;
export type Group = (typeof GROUPS)[number];

/**
 * What has the focus. A register is in the map, and what a key does nowhere else in it, it does as
 * in the map. The same is true of a changed register in the list of changes.
 * - `any`: whatever it is, also a text.
 * - `page`: no text.
 * - `list`: no text, and nothing covers the map or the changes, whichever of them is there.
 * - `map`: the same, but only for the map.
 * - `control`: a control that knows itself what the key does there.
 */
type Place = "register" | "map" | "change" | "list" | "page" | "any" | "control";

/** One line in the list of keys. The page has no other table of its keys. */
export interface Shortcut {
  readonly group: Group;
  readonly label: string;
  readonly at: Place;
  /** What each key does. `mod` is Ctrl or Command. */
  readonly keys: Readonly<Record<string, (() => unknown) | undefined>>;
  readonly when?: () => boolean;
}

/** Goes to the next register, and chooses the ones from the start of the range to it. */
async function extend(session: Session, to: "next" | "previous") {
  const { arranging, map } = session;
  arranging.startRange();
  await map.step(to);
  if (session.selected) arranging.extendTo(session.selected.node);
}

function mapShortcuts(session: Session) {
  const { arranging, changes, map } = session;
  const canArrange = () => map.canArrange;
  const list = () => (changes.isOpen ? changes.review : map);
  return {
    find: {
      group: "Map",
      label: "Find",
      at: "page",
      keys: { "/": () => session.find?.focus() },
    },
    step: {
      group: "Map",
      label: "Next or previous",
      at: "list",
      keys: { ArrowDown: () => list().step("next"), ArrowUp: () => list().step("previous") },
    },
    ends: {
      group: "Map",
      label: "First or last",
      at: "list",
      keys: { Home: () => list().step("first"), End: () => list().step("last") },
    },
    open: { group: "Map", label: "Open register", at: "control", keys: { Enter: undefined } },
    select: {
      group: "Map",
      label: "Select",
      at: "register",
      when: () => canArrange() && !session.open,
      keys: { " ": () => session.selected && arranging.toggle(session.selected.node) },
    },
    extend: {
      group: "Map",
      label: "Select more",
      at: "map",
      when: canArrange,
      keys: {
        "shift+ArrowDown": () => extend(session, "next"),
        "shift+ArrowUp": () => extend(session, "previous"),
      },
    },
    addRegister: {
      group: "Map",
      label: "+ Register",
      at: "map",
      when: canArrange,
      keys: { n: () => map.startInsertion("selection") },
    },
    moveToFolder: {
      group: "Map",
      label: "Move to folder",
      at: "map",
      when: canArrange,
      keys: { m: () => arranging.askFolder() },
    },
    moveToAddress: {
      group: "Map",
      label: "Move to address",
      at: "map",
      when: canArrange,
      keys: { "@": () => arranging.askAddress() },
    },
    delete: {
      group: "Map",
      label: "Delete",
      at: "map",
      when: canArrange,
      keys: { Delete: () => arranging.askDelete() },
    },
  } satisfies Readonly<Record<string, Shortcut>>;
}

function fieldShortcuts(session: Session) {
  const { arranging, map } = session;
  return {
    stepField: {
      group: "Fields",
      label: "Next or previous",
      at: "control",
      keys: { ArrowDown: undefined, ArrowUp: undefined },
    },
    stepValue: {
      group: "Fields",
      label: "Next or previous value",
      at: "control",
      keys: { ArrowRight: undefined, ArrowLeft: undefined },
    },
    nextField: {
      group: "Fields",
      label: "Next field",
      at: "control",
      keys: { Enter: undefined },
    },
    addField: {
      group: "Fields",
      label: "+ Field",
      at: "map",
      when: () => map.canArrange && session.open,
      keys: { f: () => arranging.addField() },
    },
    properties: {
      group: "Fields",
      label: "Properties",
      at: "map",
      when: () => session.open,
      keys: { p: () => map.toggleProperties() },
    },
    decode: {
      group: "Fields",
      label: "Decode",
      at: "map",
      when: () => session.open,
      keys: { d: () => map.toggleDecode() },
    },
    push: {
      group: "Fields",
      label: "Push",
      at: "any",
      when: () => arranging.push !== undefined,
      keys: { "mod+.": () => arranging.pushAway() },
    },
  } satisfies Readonly<Record<string, Shortcut>>;
}

function changesShortcuts({ changes, map }: Session) {
  const { undoing } = changes;
  return {
    nextBreak: {
      group: "Changes",
      label: "Next break",
      at: "list",
      keys: { b: () => (changes.isOpen ? changes.nextBreak() : map.nextBreak()) },
    },
    openChanged: {
      group: "Changes",
      label: "Open register",
      at: "change",
      keys: { Enter: () => changes.openFocused() },
    },
    showDetails: {
      group: "Changes",
      label: "Show details",
      at: "control",
      keys: { " ": undefined },
    },
    revert: {
      group: "Changes",
      label: "Revert",
      at: "list",
      when: () => changes.isOpen,
      keys: { "alt+r": () => undoing.revertFirst() },
    },
  } satisfies Readonly<Record<string, Shortcut>>;
}

function pageShortcuts(session: Session) {
  const { arranging, files, tools } = session;
  const hasSource = () => session.source !== "closed";
  return {
    source: {
      group: "Map",
      label: "Full source",
      at: "any",
      when: () => !hasSource(),
      keys: { "mod+e": () => session.showSource() },
    },
    changes: {
      group: "Map",
      label: "Changes",
      at: "page",
      keys: { c: () => session.toggleChanges() },
    },
    map: {
      group: "Source",
      label: "Map",
      at: "any",
      when: hasSource,
      keys: { "mod+e": () => session.hideSource() },
    },
    nextError: {
      group: "Source",
      label: "Next error",
      at: "any",
      keys: { F8: () => session.showNextProblem() },
    },
    repair: {
      group: "Source",
      label: "Repair",
      at: "any",
      when: () => arranging.push === undefined,
      keys: { "mod+.": () => session.repair() },
    },
    format: {
      group: "Source",
      label: "Format",
      at: "any",
      keys: { "mod+shift+f": () => tools.format() },
    },
    undo: { group: "File", label: "Undo", at: "any", keys: { "mod+z": () => session.undo() } },
    redo: {
      group: "File",
      label: "Redo",
      at: "any",
      keys: { "mod+y": () => session.redo(), "mod+shift+z": () => session.redo() },
    },
    save: { group: "File", label: files.verb, at: "any", keys: { "mod+s": () => files.save() } },
    close: { group: "File", label: "Close", at: "any", keys: { Escape: () => session.goBack() } },
    keys: { group: "File", label: "Keys", at: "page", keys: { "?": () => tools.toggleKeys() } },
  } satisfies Readonly<Record<string, Shortcut>>;
}

export function shortcutsOf(session: Session) {
  return {
    ...mapShortcuts(session),
    ...fieldShortcuts(session),
    ...changesShortcuts(session),
    ...pageShortcuts(session),
  };
}

export type Shortcuts = ReturnType<typeof shortcutsOf>;

const NAMES: Readonly<Record<string, string>> = {
  mod: "Ctrl",
  shift: "Shift",
  alt: "Alt",
  Escape: "Esc",
  Delete: "Del",
  " ": "Space",
  ArrowDown: "↓",
  ArrowUp: "↑",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/** The keys of a shortcut as the page shows them, such as `Ctrl Shift F`. */
export function keyNames({ keys }: Pick<Shortcut, "keys">): readonly string[] {
  return Object.keys(keys).map((key) =>
    key
      .split("+")
      .map((part) => NAMES[part] ?? (part.length === 1 ? part.toUpperCase() : part))
      .join(" "),
  );
}

function nameOf(event: KeyboardEvent) {
  // With Alt, a Mac gives another letter.
  if (event.altKey) return event.code === "KeyR" ? "alt+r" : "";
  if (!event.ctrlKey && !event.metaKey) {
    if (event.shiftKey && event.key.startsWith("Arrow")) return `shift+${event.key}`;
    return event.key.length === 1 ? event.key.toLowerCase() : event.key;
  }
  return `mod+${event.shiftKey ? "shift+" : ""}${event.key.toLowerCase()}`;
}

function isIn(event: KeyboardEvent, selector: string) {
  return event.target instanceof Element && event.target.closest(selector) !== null;
}

/** The places that an event has, with the narrowest one first. */
function placesOf(event: KeyboardEvent, session: Session): readonly Place[] {
  const isText = isIn(event, "input, [data-text], [aria-label=Source], [aria-label=Declaration]");
  // The strip with a question takes the other keys itself, unless the changes cover it.
  const isAsked = session.arranging.hasQuestion && !session.changes.isOpen;
  if (isText || isAsked) return ["any"];
  if (session.isCovered) return ["page", "any"];
  if (session.changes.isOpen) {
    if (session.changes.screen !== "changes") return ["page", "any"];
    return isIn(event, "[id^=change-]")
      ? ["change", "list", "page", "any"]
      : ["list", "page", "any"];
  }
  if (isIn(event, "[id^=register-]")) return ["register", "map", "list", "page", "any"];
  return ["map", "list", "page", "any"];
}

/** They only lead to another key, or to the button beside the message. */
const SILENT = new Set(["Tab", "Shift", "Control", "Meta", "Alt"]);

export function handlerOf(shortcuts: Shortcuts, session: Session) {
  const all: readonly Shortcut[] = Object.values(shortcuts);
  /** The two that close the list of keys themselves. */
  const own: readonly (Shortcut | undefined)[] = [shortcuts.keys, shortcuts.close];
  return (event: KeyboardEvent) => {
    const isMessageGone = !SILENT.has(event.key) && session.arranging.forget();
    if (isMessageGone && event.key === "Escape") {
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || isIn(event, "[role=menu]")) return;
    const name = nameOf(event);
    // A box of the strip can still have the focus while its command is on its way.
    const isOwnText =
      isIn(event, "[data-text]") ||
      (isIn(event, "input:not([data-key])") && !session.arranging.isBusy);
    if (isOwnText && /^mod\+(?:shift\+)?[zy]$/u.test(name)) return;
    const found = placesOf(event, session).flatMap((place) =>
      all.filter(
        ({ at, keys, when }) => at === place && Object.hasOwn(keys, name) && when?.() !== false,
      ),
    );
    const [shortcut] = found;
    const command = shortcut?.keys[name];
    if (!command) return;
    event.preventDefault();
    if (own.includes(shortcut)) void command();
    else void session.run(command);
  };
}
