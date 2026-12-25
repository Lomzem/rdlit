import { Effect, Fiber, type Result } from "effect";
import { endOf } from "#lib/end-of.ts";
import { outdented } from "#lib/outdented.ts";
import { SLOW } from "#lib/slow.ts";
import { formatAll, type Change, type Indent, type NotFormatted } from "./all.ts";
import { indentOf } from "./indent.ts";
import { apply } from "./layout.ts";

interface Part {
  readonly from: number;
  readonly to: number;
}

function sampleOf(text: string, changes: readonly Change[], { from, to }: Part) {
  const inside = changes
    .filter((change) => change.from >= from && change.to <= to)
    .map((change) => ({ ...change, from: change.from - from, to: change.to - from }));
  return outdented(apply(text.slice(from, to), inside.toReversed()));
}

/** The new layout of one text, which the user sees in a part of it before it replaces the old one. */
export class Formatting {
  readonly #text: string;
  readonly #part: Part;
  #work: Fiber.Fiber<Result.Result<readonly Change[], NotFormatted>>;
  indent = $state.raw<Indent>(4);
  sample = $state.raw("");
  /** Whether the user waits for the chosen indentation. */
  isWaiting = $state(false);
  /** Whether the text gets the layout as soon as it is there. */
  isTaken = $state(false);

  constructor(text: string, part: Part, indent: Indent, changes: readonly Change[]) {
    this.#text = text;
    this.#part = part;
    this.indent = indent;
    this.sample = sampleOf(text, changes, part);
    this.#work = Effect.runFork(Effect.result(Effect.succeed(changes)));
  }

  /** The sample follows as soon as the formatter answers. A layout that the user took is off. */
  choose(indent: Indent) {
    if (indent === this.indent) return;
    this.indent = indent;
    this.isTaken = false;
    const before = this.#work;
    const wait = Effect.delay(
      Effect.sync(() => (this.isWaiting = true)),
      SLOW,
    );
    this.#work = Effect.runFork(
      Fiber.interrupt(before).pipe(
        Effect.andThen(Effect.forkScoped(wait)),
        Effect.andThen(formatAll(this.#text, indent)),
        Effect.scoped,
        Effect.tap((changes) =>
          Effect.sync(() => (this.sample = sampleOf(this.#text, changes, this.#part))),
        ),
        Effect.result,
        // The next choice goes on with the waiting.
        Effect.tap(() => Effect.sync(() => (this.isWaiting = false))),
      ),
    );
  }

  /** Nobody needs the layout any more. */
  stop() {
    Effect.runFork(Fiber.interrupt(this.#work));
  }

  /** The changes for the chosen indentation, as one edit of the text, or nothing if it stopped. */
  take() {
    this.isTaken = true;
    return endOf(this.#work);
  }
}

/** Begins with the indentation that the text has. Fails if the formatter refuses the text. */
export function startFormatting(text: string, part: Part) {
  const indent = indentOf(text);
  return Effect.map(
    formatAll(text, indent),
    (changes) => new Formatting(text, part, indent, changes),
  );
}
