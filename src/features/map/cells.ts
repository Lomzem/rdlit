const CONTROLS = ":is(input, select, button):enabled";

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
 * Moves the focus between the values of the fields. Gives `false` if the key means something else
 * there, and "end" after the last field.
 */
export function moveInFields(event: KeyboardEvent): boolean | "end" {
  const control =
    event.target instanceof Element ? event.target.closest<HTMLElement>(CONTROLS) : null;
  const row = control?.closest("[data-row]");
  if (!control || !row || event.altKey || event.ctrlKey || event.metaKey) return false;
  const place = controlsOf(row).indexOf(control);
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const isForward = event.key === "ArrowRight";
    if (!leavesText(control, isForward)) return false;
    focusControl(controlsOf(row)[place + (isForward ? 1 : -1)]);
    return true;
  }
  const isDown = event.key === "ArrowDown" || event.key === "Enter";
  if ((!isDown && event.key !== "ArrowUp") || event.shiftKey) return false;
  const rows = [...(row.parentElement?.querySelectorAll("[data-row]") ?? [])];
  const next = rows[rows.indexOf(row) + (isDown ? 1 : -1)];
  if (!next) return event.key === "Enter" ? "end" : true;
  const key = control.dataset.key;
  const same = next.querySelector<HTMLElement>(`[data-key="${key}"]`);
  const fallback = key === "value-menu" ? "[data-key=value]" : "input";
  focusControl(same ?? next.querySelector<HTMLElement>(fallback));
  return true;
}
