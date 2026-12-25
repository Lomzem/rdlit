/** When an element that had the focus goes away, the page around it gets the focus, not nothing. */
export function returnFocus(element: HTMLElement) {
  const page = element.closest("main");
  let hadFocus = false;
  const enter = () => (hadFocus = true);
  // An element that goes away has no next one.
  const leave = ({ relatedTarget }: FocusEvent) => (hadFocus &&= relatedTarget === null);
  element.addEventListener("focusin", enter);
  element.addEventListener("focusout", leave);
  return () => {
    if (hadFocus && document.activeElement === document.body) page?.focus();
  };
}
