import type { Session } from "./session.svelte.ts";

/** In the order of the list of keys. */
export const GROUPS = ["Map", "Fields", "Source", "File"] as const;
export type Group = (typeof GROUPS)[number];

/**
 * What has the focus. A field and a register are in the map, and what a key does nowhere else in
 * them, it does as in the map.
 * - `any`: whatever it is, also a text.
 * - `page`: no text.
 * - `map`: no text, and nothing covers the map.
 */
type Place = "field" | "register" | "map" | "page" | "any";

/** One line in the list of keys. The page has no other table of its keys. */
export interface Shortcut {
  readonly group: Group;
  readonly label: string;
  readonly at: Place;
  /** What each key does. `mod` is Ctrl or Command. */
  readonly keys: Readonly<Record<string, () => unknown>>;
  readonly when?: () => boolean;
}

/** A button does the same with a click, so the key and the pointer cannot differ. */
function pressFocused() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.click();
}

export function shortcutsOf(session: Session) {
  const { document, files, map, tools } = session;
  const hasSource = () => session.source !== "closed";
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
      at: "map",
      keys: { ArrowDown: () => map.step("next"), ArrowUp: () => map.step("previous") },
    },
    ends: {
      group: "Map",
      label: "First or last",
      at: "map",
      keys: { Home: () => map.step("first"), End: () => map.step("last") },
    },
    open: { group: "Map", label: "Open register", at: "register", keys: { Enter: pressFocused } },
    source: {
      group: "Map",
      label: "Full source",
      at: "any",
      when: () => !hasSource(),
      keys: { "mod+e": () => session.showSource() },
    },
    stepField: {
      group: "Fields",
      label: "Next or previous",
      at: "field",
      keys: { ArrowDown: () => map.stepField("next"), ArrowUp: () => map.stepField("previous") },
    },
    endFields: {
      group: "Fields",
      label: "First or last",
      at: "field",
      keys: { Home: () => map.stepField("first"), End: () => map.stepField("last") },
    },
    nextField: {
      group: "Fields",
      label: "Next field",
      at: "field",
      keys: { Enter: () => map.leaveField() },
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
      keys: { "mod+.": () => session.repair() },
    },
    format: {
      group: "Source",
      label: "Format",
      at: "any",
      keys: { "mod+shift+f": () => tools.format() },
    },
    undo: { group: "File", label: "Undo", at: "any", keys: { "mod+z": () => document.undo() } },
    redo: {
      group: "File",
      label: "Redo",
      at: "any",
      keys: { "mod+y": () => document.redo(), "mod+shift+z": () => document.redo() },
    },
    save: { group: "File", label: files.verb, at: "any", keys: { "mod+s": () => files.save() } },
    close: { group: "File", label: "Close", at: "any", keys: { Escape: () => session.goBack() } },
    keys: { group: "File", label: "Keys", at: "page", keys: { "?": () => tools.toggleKeys() } },
  } satisfies Readonly<Record<string, Shortcut>>;
}

export type Shortcuts = ReturnType<typeof shortcutsOf>;

const NAMES: Readonly<Record<string, string>> = {
  mod: "Ctrl",
  shift: "Shift",
  Escape: "Esc",
  ArrowDown: "↓",
  ArrowUp: "↑",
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
  if (event.altKey) return "";
  if (!event.ctrlKey && !event.metaKey) return event.key;
  return `mod+${event.shiftKey ? "shift+" : ""}${event.key.toLowerCase()}`;
}

function isIn(event: KeyboardEvent, selector: string) {
  return event.target instanceof Element && event.target.closest(selector) !== null;
}

/** The places that an event has, with the narrowest one first. */
function placesOf(event: KeyboardEvent, isCovered: boolean): readonly Place[] {
  if (isIn(event, "input, [aria-label=Source], [aria-label=Declaration]")) return ["any"];
  if (isCovered) return ["page", "any"];
  if (isIn(event, "[id^=field-]")) return ["field", "map", "page", "any"];
  if (isIn(event, "[id^=register-]")) return ["register", "map", "page", "any"];
  return ["map", "page", "any"];
}

export function handlerOf(shortcuts: Shortcuts, session: Session) {
  const all: readonly Shortcut[] = Object.values(shortcuts);
  /** The two that close the list of keys themselves. */
  const own: readonly Shortcut[] = [shortcuts.keys, shortcuts.close];
  return (event: KeyboardEvent) => {
    if (event.defaultPrevented || isIn(event, "[role=menu]")) return;
    const name = nameOf(event);
    if (isIn(event, "input") && /^mod\+(?:shift\+)?[zy]$/u.test(name)) return;
    const found = placesOf(event, session.isCovered).flatMap((place) =>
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
