import { Effect, Fiber } from "effect";
import { remove } from "#features/documents";
import { openSession, type Opening, type Session } from "./session.svelte.ts";

type Theme = "light" | "dark";

/** The page: at most one open file, and what the user chose for all files. */
export class Workbench {
  session = $state.raw<Session>();
  /** The file that the browser could not read. */
  unread = $state<string>();
  proportional = $state(false);
  isDark = $state(false);

  /** The file that is on its way. Only the last one opens. */
  #opening: Fiber.Fiber<void> | undefined;

  /**
   * Edits that the user gives up do not come back when the same file opens again. The page shows
   * the closed file until the next one is ready.
   */
  readonly #replace = Effect.fnUntraced(
    { self: this },
    function* (opening: Opening) {
      if (this.session) {
        const { id, edited, access } = this.session.view;
        const discards = edited && access === "write";
        if (discards && !globalThis.confirm("Discard edits?")) return;
        yield* this.session.close;
        if (discards) yield* Effect.ignore(remove(id));
      }
      this.session = yield* Effect.interruptible(openSession(opening)).pipe(
        Effect.onError(() => Effect.sync(() => (this.session = undefined))),
      );
      this.unread = undefined;
    },
    Effect.uninterruptible,
  );

  #open<E>(name: string, reading: Effect.Effect<Opening, E>) {
    const before = this.#opening;
    this.#opening = Effect.runFork(
      Effect.andThen(
        before ? Fiber.interrupt(before) : Effect.void,
        Effect.flatMap(reading, this.#replace),
      ).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            this.unread = name;
          }),
        ),
      ),
    );
  }

  create() {
    const name = "new.rdl";
    this.#open(name, Effect.succeed({ source: { newFile: name }, showSource: true }));
  }

  /** Without a permission for the clipboard, the user can paste in the empty source. */
  paste(
    reading = Effect.orElseSucceed(
      Effect.tryPromise(() => navigator.clipboard.readText()),
      () => "",
    ),
  ) {
    const name = "untitled.rdl";
    this.#open(
      name,
      Effect.map(reading, (pasted) => ({ source: { newFile: name }, pasted, showSource: true })),
    );
  }

  /** Reads the file first, because one that cannot open must not close another one. */
  read(source: File | null | undefined) {
    if (!source) return;
    const readable = Effect.tryPromise(async () =>
      new TextDecoder("utf-8", { fatal: true }).decode(await source.arrayBuffer()),
    );
    this.#open(source.name, Effect.as(readable, { source, showSource: false }));
  }

  /** A choice that equals the system follows it again. */
  toggleTheme() {
    const theme: Theme = this.isDark ? "light" : "dark";
    this.isDark = !this.isDark;
    const { dataset } = document.documentElement;
    if (matchMedia("(prefers-color-scheme: dark)").matches === this.isDark) delete dataset.theme;
    else dataset.theme = theme;
  }

  followSystem = () => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      if (!document.documentElement.dataset.theme) this.isDark = system.matches;
    };
    follow();
    system.addEventListener("change", follow);
    return () => system.removeEventListener("change", follow);
  };
}
