import type { Steps } from "./steps.ts";

/** The milliseconds of one slice, so that a key never waits longer. */
const SLICE = 6;

/** Does steps until the time is over. Gives nothing if there are more. */
function slice<T>(steps: Steps<T>): { readonly value: T } | undefined {
  const end = performance.now() + SLICE;
  let next = steps.next();
  while (next.done !== true) {
    if (performance.now() > end) return undefined;
    next = steps.next();
  }
  return { value: next.value };
}

/** A value that is there at once if it needs one slice, and else follows between the keys. */
export class Calculation<T> {
  readonly #steps: Steps<T>;
  #known: { readonly value: T } | undefined;
  #isStopped = false;
  #resolve: (value: T | undefined) => void = () => undefined;
  /** Nothing if it was stopped. */
  readonly done: Promise<T | undefined>;

  constructor(steps: Steps<T>) {
    this.#steps = steps;
    const first = slice(steps);
    this.#known = $state.raw(first);
    this.done = new Promise((resolve) => {
      this.#resolve = resolve;
    });
    if (first) this.#resolve(first.value);
    else this.#later();
  }

  get isKnown() {
    return this.#known !== undefined;
  }

  get value() {
    return this.#known?.value;
  }

  #later() {
    setTimeout(() => {
      if (this.#isStopped) return;
      const known = slice(this.#steps);
      if (!known) {
        this.#later();
        return;
      }
      this.#known = known;
      this.#resolve(known.value);
    });
  }

  stop() {
    this.#isStopped = true;
    if (!this.isKnown) this.#resolve(undefined);
  }
}

/** The calculation for the newest question. The one before stops, unless something else waits for it. */
export class Newest<T> {
  #current: Calculation<T> | undefined;

  ask(steps: Steps<T> | undefined) {
    this.#current?.stop();
    this.#current = steps && new Calculation(steps);
    return this.#current;
  }

  /** The calculation goes on without this one. */
  release() {
    this.#current = undefined;
  }
}
