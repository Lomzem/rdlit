import type { Session } from "./session.svelte.ts";

/** What each key does anywhere on the page. `mod` is Ctrl or Command. */
function shortcuts(session: Session): Readonly<Record<string, () => unknown>> {
  return {
    "mod+s": () => session.files.save(),
    "mod+e": () => session.toggleSource(),
    "mod+.": () => session.repair(),
    "mod+z": () => session.document.undo(),
    "mod+y": () => session.document.redo(),
    "mod+shift+z": () => session.document.redo(),
    F8: () => session.showNextProblem(),
    Escape: () => {
      if (session.files.comparison) return session.files.closeComparison();
      if (session.source !== "closed") return session.hideSource();
      return session.open ? session.map.close() : session.files.dismiss();
    },
  };
}

/** What a key does while no text has the focus. */
function mapKeys(session: Session): Readonly<Record<string, () => unknown>> {
  return {
    "/": () => session.find?.focus(),
    ArrowDown: () => session.map.step("next"),
    ArrowUp: () => session.map.step("previous"),
    Home: () => session.map.step("first"),
    End: () => session.map.step("last"),
  };
}

function nameOf(event: KeyboardEvent) {
  if (event.altKey) return "";
  if (!event.ctrlKey && !event.metaKey) return event.key;
  return `mod+${event.shiftKey ? "shift+" : ""}${event.key.toLowerCase()}`;
}

function isIn(event: KeyboardEvent, selector: string) {
  return event.target instanceof Element && event.target.closest(selector) !== null;
}

export function keysOf(session: Session) {
  const anywhere = shortcuts(session);
  const onMap = mapKeys(session);
  return (event: KeyboardEvent) => {
    if (event.defaultPrevented || isIn(event, "[role=menu]")) return;
    const name = nameOf(event);
    const isNative = isIn(event, "input") && /^mod\+(?:shift\+)?[zy]$/u.test(name);
    const isText = isIn(event, "input, [aria-label=Source], [aria-label=Declaration]");
    const run = isNative ? undefined : (anywhere[name] ?? (isText ? undefined : onMap[name]));
    if (!run) return;
    event.preventDefault();
    void run();
  };
}
