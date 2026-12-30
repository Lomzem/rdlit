import type { Jump, MapState } from "#features/map";
import type { Session } from "./session.svelte.ts";

/** In the order of the list of keys. */
export const GROUPS = ["Map", "Fields", "Changes", "Source", "File"] as const;
export type Group = (typeof GROUPS)[number];

/**
 * What has the focus. A register is in the map, and what a key does nowhere else in it, it does as
 * in the map. The same is true of a changed register in the list of changes.
 * - `any`: includes editors and selects.
 * - `page`: outside editors and selects.
 * - `list`: as for the page, and nothing covers the map or the changes.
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
  readonly repeat?: boolean;
}

/** Goes to the next register, and chooses the ones from the start of the range to it. */
async function extend(session: Session, to: "next" | "previous") {
  const { arranging, map } = session;
  if (map.shortcutRegister() !== undefined) arranging.startRange();
  await map.step(to);
  const node = map.shortcutRegister();
  if (node !== undefined) arranging.extendTo(node);
}

function jump(map: MapState, target: Jump, label: string, key: string): Shortcut {
  return {
    group: target === "name" || target === "address" ? "Map" : "Fields",
    label,
    at: "map",
    when: () => map.canJump(target),
    keys: { [key]: () => map.jump(target) },
  };
}

function mapShortcuts(session: Session) {
  const { arranging, changes, map } = session;
  const canArrange = () => map.canArrange;
  const canSelect = () => canArrange() && !session.open;
  const hasRegisters = () =>
    canArrange() && (map.shortcutRegister() !== undefined || arranging.chosen.length > 0);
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
      repeat: true,
      keys: { ArrowDown: () => list().step("next"), ArrowUp: () => list().step("previous") },
    },
    ends: {
      group: "Map",
      label: "First or last",
      at: "list",
      repeat: true,
      keys: { Home: () => list().step("first"), End: () => list().step("last") },
    },
    open: { group: "Map", label: "Open register", at: "control", keys: { Enter: undefined } },
    registerName: jump(map, "name", "Register identifier", "F2"),
    address: jump(map, "address", "Address", "a"),
    select: {
      group: "Map",
      label: "Select",
      at: "register",
      when: canSelect,
      keys: { " ": () => session.selected && arranging.toggle(session.selected.node) },
    },
    extend: {
      group: "Map",
      label: "Select more",
      at: "map",
      repeat: true,
      when: canSelect,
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
    addAnother: {
      group: "Map",
      label: "Add another register",
      at: "control",
      keys: { "shift+Enter": undefined },
    },
    moveToFolder: {
      group: "Map",
      label: "Group…",
      at: "map",
      when: hasRegisters,
      keys: { m: () => arranging.askFolder() },
    },
    moveToAddress: {
      group: "Map",
      label: "Move to address",
      at: "map",
      when: hasRegisters,
      keys: { "@": () => arranging.askAddress() },
    },
    delete: {
      group: "Map",
      label: "Delete",
      at: "map",
      when: hasRegisters,
      keys: { Delete: () => arranging.askDelete() },
    },
  } satisfies Readonly<Record<string, Shortcut>>;
}

function fieldShortcuts(session: Session) {
  const { arranging, map } = session;
  return {
    previousRegister: {
      group: "Fields",
      label: "Previous register",
      at: "map",
      when: () => map.adjacent(-1) !== undefined,
      keys: { "alt+shift+ArrowUp": () => map.stepRegister(-1) },
    },
    nextRegister: {
      group: "Fields",
      label: "Next register",
      at: "map",
      when: () => map.adjacent(1) !== undefined,
      keys: { "alt+shift+ArrowDown": () => map.stepRegister(1) },
    },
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
    previousField: {
      group: "Fields",
      label: "Previous field",
      at: "control",
      keys: { "shift+Enter": undefined },
    },
    fieldName: jump(map, "field", "Field identifier", "i"),
    bits: jump(map, "bits", "Bits", "["),
    bitRange: {
      group: "Fields",
      label: "Bit range",
      at: "control",
      keys: { "alt+ArrowDown": undefined },
    },
    software: jump(map, "software", "Software access", "s"),
    hardware: jump(map, "hardware", "Hardware access", "h"),
    reset: jump(map, "reset", "Reset", "r"),
    enumeration: jump(map, "enum", "Enum", "e"),
    stepEnum: {
      group: "Fields",
      label: "Enum row",
      at: "control",
      keys: { ArrowDown: undefined, ArrowUp: undefined },
    },
    addEnumValue: {
      group: "Fields",
      label: "+ Enum value",
      at: "control",
      keys: { "shift+Enter": undefined },
    },
    addField: jump(map, "addField", "+ Field", "f"),
    properties: jump(map, "properties", "Properties", "p"),
    decode: jump(map, "decode", "Decode", "d"),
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
      repeat: true,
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
    switchPane: {
      group: "Source",
      label: "Switch pane",
      at: "any",
      when: () => session.canSwitchPane,
      keys: { "mod+\\": () => session.switchPane() },
    },
    nextError: {
      group: "Source",
      label: "Next error",
      at: "any",
      repeat: true,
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
    commands: {
      group: "File",
      label: "Commands",
      at: "any",
      keys: { "mod+k": () => tools.toggleCommands() },
    },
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

type Key = Pick<
  KeyboardEvent,
  | "key"
  | "code"
  | "ctrlKey"
  | "metaKey"
  | "altKey"
  | "shiftKey"
  | "defaultPrevented"
  | "isComposing"
  | "keyCode"
  | "getModifierState"
>;

export function nameOf(event: Key) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.getModifierState("AltGraph")
  )
    return undefined;
  const { ctrlKey, metaKey, altKey, shiftKey, key } = event;
  if (ctrlKey && metaKey) return undefined;
  const mod = ctrlKey || metaKey;
  // With Alt, a Mac gives another letter.
  if (altKey) {
    if (!mod && shiftKey && (key === "ArrowUp" || key === "ArrowDown")) return `alt+shift+${key}`;
    if (mod || shiftKey || event.code !== "KeyR") return undefined;
    return "alt+r";
  }
  if (!mod && /^[\p{P}\p{S}]$/u.test(key)) return key;
  const name = key.length === 1 ? key.toLowerCase() : key;
  return `${mod ? "mod+" : ""}${shiftKey ? "shift+" : ""}${name}`;
}

export type Focus = "local" | "editor" | "menu" | "register" | "change" | "page";

function focusOf({ target }: KeyboardEvent, session: Session): Focus {
  if (!(target instanceof Element)) return "page";
  if (target.closest("dialog, [role=dialog], [role=alertdialog], [role=menu]")) return "menu";
  // A box of the strip can still have the focus while its command is on its way.
  if (
    target.closest("textarea, [data-text]") ||
    (target instanceof HTMLElement && target.isContentEditable) ||
    (target.closest("input:not([data-key])") && !session.arranging.isBusy)
  )
    return "local";
  if (target.closest("input, select, code, [data-register-editor], [aria-label=Source]"))
    return "editor";
  if (target.closest("[id^=register-]")) return "register";
  if (target.closest("[id^=change-]")) return "change";
  return "page";
}

function canStepFrom(target: EventTarget | null, session: Session) {
  if (!(target instanceof Element) || !target.closest("[data-register-editor]")) return false;
  if (target instanceof HTMLInputElement)
    return target.type === "text" && !session.editing.hasDraft;
  return target.matches("button, pre, select");
}

interface Context {
  readonly asked: boolean;
  readonly covered: boolean;
  readonly changes: Session["changes"]["screen"];
}

/** The places that an event has, with the narrowest one first. */
export function placesOf(focus: Focus, { asked, covered, changes }: Context): readonly Place[] {
  if (focus === "menu") return [];
  if (focus === "local" || focus === "editor") return ["any"];
  // The strip with a question takes the other keys itself, unless the changes cover it.
  if (asked && changes === "closed") return ["any"];
  if (covered) return ["page", "any"];
  if (changes !== "closed") {
    if (changes !== "changes") return ["page", "any"];
    return focus === "change" ? ["change", "list", "page", "any"] : ["list", "page", "any"];
  }
  if (focus === "register") return ["register", "map", "list", "page", "any"];
  return ["map", "list", "page", "any"];
}

/** They only lead to another key, or to the button beside the message. */
const SILENT = new Set(["Tab", "Shift", "Control", "Meta", "Alt"]);

export function handlerOf(shortcuts: Shortcuts, session: Session) {
  const all: readonly Shortcut[] = Object.values(shortcuts);
  const own: readonly (Shortcut | undefined)[] = [
    shortcuts.keys,
    shortcuts.close,
    shortcuts.commands,
  ];
  return (event: KeyboardEvent) => {
    const name = nameOf(event);
    if (!name) return;
    const focus = focusOf(event, session);
    const action =
      focus === "editor" && event.target instanceof HTMLButtonElement
        ? event.target.dataset.mapShortcut
        : undefined;
    const isButtonShortcut =
      (action === "properties" || action === "addRegister") &&
      Object.hasOwn(shortcuts[action].keys, name) &&
      !session.editing.hasDraft &&
      !session.arranging.isBusy;
    const isRegisterStep =
      focus === "editor" &&
      (Object.hasOwn(shortcuts.previousRegister.keys, name) ||
        Object.hasOwn(shortcuts.nextRegister.keys, name)) &&
      canStepFrom(event.target, session);
    const places = placesOf(isButtonShortcut || isRegisterStep ? "page" : focus, {
      asked: session.arranging.hasQuestion,
      covered: session.isCovered,
      changes: session.changes.screen,
    });
    if (places.length === 0) return;
    const isMessageGone = !event.repeat && !SILENT.has(event.key) && session.arranging.forget();
    if (isMessageGone && name === "Escape") {
      event.preventDefault();
      return;
    }
    const found = places.flatMap((place) =>
      all.filter(
        ({ at, keys, when }) => at === place && Object.hasOwn(keys, name) && when?.() !== false,
      ),
    );
    const [shortcut] = found;
    const command = shortcut?.keys[name];
    if (!command || (event.repeat && !shortcut.repeat)) {
      if (isRegisterStep && event.target instanceof HTMLSelectElement) event.preventDefault();
      return;
    }
    if (focus === "local" && (shortcut === shortcuts.undo || shortcut === shortcuts.redo)) return;
    event.preventDefault();
    if (own.includes(shortcut)) void command();
    else void session.run(command);
  };
}
