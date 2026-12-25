interface Held {
  readonly data: Promise<unknown>;
}

const RealWorker = globalThis.Worker;
let real: Worker | undefined;
const waiting: ((data: unknown) => void)[] = [];

/**
 * One real Worker reads all texts. It may do so because the first request has the whole text. Only
 * the numbers of its maps go on, so a test of those needs a real one for each held one.
 */
function ask(url: URL, request: unknown): Held {
  if (!real) {
    real = new RealWorker(url);
    real.addEventListener("message", ({ data }: MessageEvent<unknown>) => waiting.shift()?.(data));
  }
  real.postMessage(request);
  const { promise, resolve } = Promise.withResolvers<unknown>();
  waiting.push(resolve);
  return { data: promise };
}

function stop() {
  real?.terminate();
  real = undefined;
  waiting.length = 0;
}

/** Takes the place of `Worker`. A test says when it answers and when it crashes. */
export class HeldWorker extends EventTarget {
  static current: HeldWorker | undefined;
  static #isShared = true;
  readonly #url: URL;
  #held: Held | undefined;
  #isNew = true;

  constructor(url: URL) {
    super();
    this.#url = url;
    HeldWorker.current = this;
  }

  get isBusy() {
    return this.#held !== undefined;
  }

  postMessage(request: object) {
    if (this.#held) throw new Error("The Worker has a request already");
    if (this.#isNew && !("text" in request)) throw new Error("A new Worker needs the whole text");
    this.#isNew = false;
    this.#held = ask(this.#url, request);
  }

  async answer() {
    const held = this.#held;
    const data = await held?.data;
    if (!held || this.#held !== held) return;
    this.#held = undefined;
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  crash() {
    this.dispatchEvent(new Event("error", { cancelable: true }));
  }

  terminate() {
    this.#held = undefined;
    if (HeldWorker.current === this) HeldWorker.current = undefined;
    if (!HeldWorker.#isShared) stop();
  }

  static install({ isShared = true } = {}) {
    HeldWorker.#isShared = isShared;
    Object.assign(globalThis, { Worker: HeldWorker });
  }

  static remove() {
    stop();
    Object.assign(globalThis, { Worker: RealWorker });
  }
}
