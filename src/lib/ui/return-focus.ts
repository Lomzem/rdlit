import { tick } from "svelte";

/** Also inside a shadow root, which the document does not look into. */
function focused() {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element instanceof HTMLElement ? element : undefined;
}

/**
 * When an element that had the focus goes away, what had the focus before it gets it back. If that
 * is gone too, the page around them gets it, not nothing.
 */
export function returnFocus(element: HTMLElement) {
  const before = focused();
  const page = element.closest("main");
  // A child can take the focus before this runs.
  let hadFocus = element.contains(document.activeElement);
  const enter = () => (hadFocus = true);
  // An element that goes away has no next one.
  const leave = ({ relatedTarget }: FocusEvent) => (hadFocus &&= relatedTarget === null);
  element.addEventListener("focusin", enter);
  element.addEventListener("focusout", leave);
  return () => {
    if (!hadFocus) return;
    // Until then, what is around `before` can still be inert.
    queueMicrotask(async () => {
      await tick();
      if (document.activeElement !== document.body) return;
      if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true });
      else page?.focus();
    });
  };
}
