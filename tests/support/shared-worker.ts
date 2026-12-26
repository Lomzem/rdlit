const RealWorker = globalThis.Worker;
let real: Worker | undefined;
let last: Promise<unknown> = Promise.resolve();

/** Takes the place of `Worker`, and gives its requests to the one that runs already. */
class SharedWorker extends EventTarget {
  readonly #real: Worker;

  constructor(url: URL) {
    super();
    real ??= new RealWorker(url);
    this.#real = real;
    this.#real.addEventListener("message", this.#pass);
  }

  readonly #pass = ({ data }: MessageEvent<unknown>) => {
    this.dispatchEvent(new MessageEvent("message", { data }));
  };

  postMessage(request: object) {
    this.#real.postMessage(request);
  }

  terminate() {
    this.#real.removeEventListener("message", this.#pass);
  }
}

/**
 * Runs with one Worker for all calls, because the start of one takes longer than most tests. One
 * call is ready before the next one starts: the Worker knows only the last text.
 */
export function withSharedWorker<Value>(run: () => Promise<Value>): Promise<Value> {
  const started = last.then(() => {
    const before = globalThis.Worker;
    Object.assign(globalThis, { Worker: SharedWorker });
    return run().finally(() => Object.assign(globalThis, { Worker: before }));
  });
  last = started.catch(() => undefined);
  return started;
}
