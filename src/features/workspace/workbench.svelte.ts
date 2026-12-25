import { Effect, Fiber } from "effect";
import { recent, remove } from "#features/documents";
import { prefer, preference } from "./preferences.ts";
import { openSession, type Opening, type Session } from "./session.svelte.ts";
import { remembered } from "./tab.ts";

type Theme = "light" | "dark";

/** The page: at most one open file, and what the user chose for all files. */
export class Workbench {
  session = $state.raw<Session>();
  /** The file that the browser could not read. */
  unread = $state<string>();
  proportional = $state(false);
  isDark = $state(false);
  /** Whether the buttons work. The page has its first paint before that. */
  isReady = $state(false);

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
        const discards = (edited || this.session.hasPending) && access === "write";
        if (discards && !globalThis.confirm("Discard edits?")) return;
        yield* this.session.close;
        if (discards) yield* Effect.ignore(remove(id));
      }
      this.session = yield* Effect.interruptible(openSession(opening)).pipe(
        Effect.onError(() => Effect.sync(() => (this.session = undefined))),
        Effect.tapError(() => this.#refuse(opening.name)),
      );
      this.unread = undefined;
    },
    Effect.uninterruptible,
  );

  #refuse(name: string) {
    return Effect.sync(() => {
      this.unread = name;
    });
  }

  #open<E>(reading: Effect.Effect<Opening, E>) {
    const before = this.#opening;
    this.#opening = Effect.runFork(
      Effect.andThen(
        before ? Fiber.interrupt(before) : Effect.void,
        Effect.ignore(Effect.flatMap(reading, this.#replace)),
      ),
    );
  }

  /** Goes on with the document that this tab had before a reload, or else with the last one. */
  restore = () => {
    const mine = remembered();
    const last = Effect.map(recent, (all) => all.find(({ id }) => id === mine) ?? all[0]);
    this.#open(
      Effect.map(Effect.flatMap(last, Effect.fromNullishOr), ({ id, name }) => ({
        name,
        source: id,
      })),
    );
  };

  create() {
    const name = "new.rdl";
    this.#open(Effect.succeed({ name, source: { newFile: name } }));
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
      Effect.map(reading, (pasted) => ({
        name,
        source: { newFile: name },
        pasted,
        showSource: true,
      })),
    );
  }

  /** Reads the file first, because one that cannot open must not close another one. */
  read(source: File | null | undefined) {
    if (!source) return;
    const { name } = source;
    const readable = Effect.tryPromise(async () =>
      new TextDecoder("utf-8", { fatal: true }).decode(await source.arrayBuffer()),
    ).pipe(Effect.tapError(() => this.#refuse(name)));
    this.#open(Effect.as(readable, { name, source }));
  }

  /** A choice that equals the system follows it again. */
  toggleTheme() {
    const theme: Theme = this.isDark ? "light" : "dark";
    this.isDark = !this.isDark;
    const { dataset } = document.documentElement;
    const isSystem = matchMedia("(prefers-color-scheme: dark)").matches === this.isDark;
    if (isSystem) delete dataset.theme;
    else dataset.theme = theme;
    prefer("theme", isSystem ? undefined : theme);
  }

  toggleFont() {
    this.proportional = !this.proportional;
    prefer("font", this.proportional ? "proportional" : undefined);
  }

  /** Takes up the choices from before a reload, and follows the system where there are none. */
  attach = () => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      const { theme } = document.documentElement.dataset;
      this.isDark = theme ? theme === "dark" : system.matches;
    };
    follow();
    this.proportional = preference("font") !== null;
    this.isReady = true;
    system.addEventListener("change", follow);
    return () => system.removeEventListener("change", follow);
  };
}
