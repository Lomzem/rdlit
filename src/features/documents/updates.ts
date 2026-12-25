import { Cause, Effect, Exit } from "effect";

/** Delivers in order, also when a listener causes the next update. */
export class Updates<A> {
  readonly #listeners = new Set<(update: A) => void>();
  readonly #waiting: A[] = [];
  #delivering = false;

  readonly subscribe = (listener: (update: A) => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  publish(update: A) {
    this.#waiting.push(update);
    if (!this.#delivering) this.#deliver();
  }

  #deliver() {
    this.#delivering = true;
    for (const update of this.#waiting) {
      for (const listener of this.#listeners) {
        const exit = Effect.runSyncExit(Effect.sync(() => listener(update)));
        if (Exit.isFailure(exit)) reportError(Cause.squash(exit.cause));
      }
    }
    this.#waiting.length = 0;
    this.#delivering = false;
  }
}
