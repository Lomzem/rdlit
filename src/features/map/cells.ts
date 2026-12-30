import type { Box } from "#features/edit";

const CONTROLS = ":is(input, select, button):enabled:not([data-range])";

function controlsOf(row: Element | null | undefined) {
  return [...(row?.querySelectorAll<HTMLElement>(CONTROLS) ?? [])].filter(
    (control) => !control.closest("[inert]"),
  );
}

export function focusControl(control: HTMLElement | null | undefined) {
  control?.focus({ preventScroll: true });
  if (control instanceof HTMLInputElement) control.select();
  control?.scrollIntoView({ block: "nearest" });
}

/** Its own keys move through the list. */
export function isListOpen({ target }: Event) {
  if (!(target instanceof Element)) return false;
  if (target.closest("[role=menu]")) return true;
  const list = target.closest("select");
  return list !== null && CSS.supports("selector(:open)") && list.matches(":open");
}

/** Left and Right belong to the text until the caret is at its end. */
function leavesText(control: HTMLElement, isForward: boolean) {
  if (!(control instanceof HTMLInputElement)) return true;
  const { selectionStart, selectionEnd, value } = control;
  return selectionStart !== selectionEnd || selectionStart === (isForward ? value.length : 0);
}

/**
 * Moves within the table. Crossing between the word and a field returns the box to focus
 * after validation. Enter past the table returns "end".
 */
export function moveInFields(event: KeyboardEvent): boolean | "end" | Box {
  const control =
    event.target instanceof Element ? event.target.closest<HTMLElement>(CONTROLS) : null;
  if (!control || event.altKey || event.ctrlKey || event.metaKey) return false;
  const { key, shiftKey } = event;
  if (shiftKey && key.startsWith("Arrow")) return false;
  const column = control.dataset.key;
  if (key === "ArrowDown" && column === "word") return { field: 0, key: "value" };
  const row = control.closest("[data-row]");
  if (!row) return false;
  if (key === "Tab" || key === "ArrowLeft" || key === "ArrowRight") {
    const forward = key === "Tab" ? !shiftKey : key === "ArrowRight";
    if (key !== "Tab" && !leavesText(control, forward)) return false;
    const controls = controlsOf(row);
    const next = controls[controls.indexOf(control) + (forward ? 1 : -1)];
    if (!next && key === "Tab") return false;
    focusControl(next);
    return true;
  }
  if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Enter") return false;
  const down = key === "ArrowDown" || (key === "Enter" && !shiftKey);
  const next = down ? row.nextElementSibling : row.previousElementSibling;
  if (!next && key === "ArrowUp" && column === "value") return { field: -1, key: "word" };
  if (!next) return key === "Enter" ? "end" : true;
  const same = next.querySelector<HTMLElement>(`[data-key="${column}"]`);
  const fallback = column === "value-menu" ? "[data-key=value]" : "input";
  focusControl(same ?? next.querySelector<HTMLElement>(fallback));
  return true;
}
