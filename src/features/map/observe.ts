type Listener = (entry: ResizeObserverEntry) => void;

const listeners = new WeakMap<Element, Set<Listener>>();
let observer: ResizeObserver | undefined;

function sharedObserver() {
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      const set = listeners.get(entry.target);
      if (!set) continue;
      for (const listen of set) listen(entry);
    }
  });
  return observer;
}

/** Observes box size changes without forcing a synchronous layout on mount. */
export function observeBox(listen: Listener) {
  return (element: Element) => {
    const set = listeners.get(element) ?? new Set<Listener>();
    set.add(listen);
    listeners.set(element, set);
    sharedObserver().observe(element);
    return () => {
      set.delete(listen);
      if (set.size === 0) {
        listeners.delete(element);
        observer?.unobserve(element);
      }
    };
  };
}

export function borderWidthOf(entry: ResizeObserverEntry) {
  return entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width;
}

export function borderHeightOf(entry: ResizeObserverEntry) {
  return entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
}
