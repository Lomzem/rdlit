import type { Session } from "./session.svelte.ts";

/** What each key does anywhere on the page. `mod` is Ctrl or Command. */
function shortcuts(session: Session): Readonly<Record<string, () => unknown>> {
  return {
    "mod+s": () => session.files.save(),
    "mod+e": () => session.toggleSource(),
    "mod+.": () => {
      if (session.arranging.push) session.arranging.pushAway();
      else session.repair();
    },
    "mod+z": () => session.undo(),
    "mod+y": () => session.document.redo(),
    "mod+shift+z": () => session.document.redo(),
    F8: () => session.showNextProblem(),
    Escape: () => {
      if (session.files.comparison) return session.files.closeComparison();
      if (session.arranging.isAsking || session.arranging.isBusy)
        return session.map.cancelCommand();
      if (session.changes.isOpen) return session.changes.escape();
      if (session.source !== "closed") return session.hideSource();
      return session.open ? session.map.close() : session.files.dismiss();
    },
  };
}

/** Goes to the next register, and chooses the ones from the start of the range to it. */
async function extend(session: Session, to: "next" | "previous") {
  const { arranging, map } = session;
  arranging.startRange();
  await map.step(to);
  if (session.selected) arranging.extendTo(session.selected.node);
}

/** What a key does to registers and fields while no text has the focus. */
function editKeys(session: Session): Readonly<Record<string, () => unknown>> {
  const { arranging } = session;
  if (!session.map.canArrange) return {};
  return {
    n: () => arranging.askRegister(),
    m: () => arranging.askFolder(),
    "@": () => arranging.askAddress(),
    Delete: () => arranging.askDelete(),
    "shift+ArrowDown": () => extend(session, "next"),
    "shift+ArrowUp": () => extend(session, "previous"),
    ...(session.open
      ? { f: () => arranging.addField() }
      : { " ": () => session.selected && arranging.toggle(session.selected.node) }),
  };
}

function formKeys({ map, open }: Session): Readonly<Record<string, () => unknown>> {
  if (!open) return {};
  return { p: () => map.toggleProperties(), d: () => map.toggleDecode() };
}

/** What a key does while no text has the focus. */
function mapKeys(session: Session): Readonly<Record<string, () => unknown>> {
  return {
    "/": () => session.find?.focus(),
    ArrowDown: () => session.map.step("next"),
    ArrowUp: () => session.map.step("previous"),
    Home: () => session.map.step("first"),
    End: () => session.map.step("last"),
    b: () => session.map.nextBreak(),
    c: () => session.toggleChanges(),
  };
}

/** What a key does while the changes have the place of the map. */
function changesKeys(session: Session): Readonly<Record<string, () => unknown>> {
  const { changes } = session;
  const { review, undoing } = changes;
  return {
    "/": () => session.find?.focus(),
    c: () => session.toggleChanges(),
    ...(changes.screen === "changes" && {
      ArrowDown: () => review.step("next"),
      ArrowUp: () => review.step("previous"),
      Home: () => review.step("first"),
      End: () => review.step("last"),
      Enter: () => changes.openFocused(),
      b: () => changes.nextBreak(),
      "alt+r": () => undoing.revertFirst(),
    }),
  };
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

/** They only lead to another key, or to the button beside the message. */
const SILENT = new Set(["Tab", "Shift", "Control", "Meta", "Alt"]);

export function keysOf(session: Session) {
  const anywhere = shortcuts(session);
  const onMap = mapKeys(session);
  const commandFor = (event: KeyboardEvent, name: string) => {
    // A button takes these keys itself.
    if (session.files.comparison) return undefined;
    if (session.changes.isOpen) {
      if (name === "Enter" && !isIn(event, "[id^=change-]")) return undefined;
      return changesKeys(session)[name];
    }
    if (session.arranging.hasQuestion || (name === " " && !isIn(event, "[id^=register-]")))
      return undefined;
    return onMap[name] ?? formKeys(session)[name] ?? editKeys(session)[name];
  };
  return (event: KeyboardEvent) => {
    const isMessageGone = !SILENT.has(event.key) && session.arranging.forget();
    if (isMessageGone && event.key === "Escape") {
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || isIn(event, "[role=menu]")) return;
    const name = nameOf(event);
    // A box of the strip can still have the focus while its command is on its way.
    const isNative =
      isIn(event, "input:not([data-key])") &&
      !session.arranging.isBusy &&
      /^mod\+(?:shift\+)?[zy]$/u.test(name);
    const isText = isIn(event, "input, textarea, [aria-label=Source], [aria-label=Declaration]");
    const run = isNative
      ? undefined
      : (anywhere[name] ?? (isText ? undefined : commandFor(event, name)));
    if (!run) return;
    event.preventDefault();
    void run();
  };
}
