import { Effect, Fiber } from "effect";
import {
  check,
  dropped,
  FileError,
  pick,
  NotFound,
  recent,
  StorageError,
  type DocumentId,
} from "#features/documents";
import { unreadFact, waitingFact, type Fact, type Reason } from "#features/files";
import { SLOW } from "#lib/slow.ts";
import { prefer, preference } from "./preferences.ts";
import { openSession, type Opening, type Session } from "./session.svelte.ts";
import { forget, remembered } from "./tab.ts";

type Theme = "light" | "dark";

/** What the user waits for before another file opens. A slow disk goes on in the background. */
const PATIENCE = "1 second";

function reasonOf(error: Effect.Error<ReturnType<typeof openSession>>): Reason {
  if (error instanceof FileError || error instanceof StorageError) return error.reason;
  return error instanceof NotFound ? "removed" : "failed";
}

/** Two new files must not look the same in the list. */
function freeName(base: string) {
  return Effect.map(
    Effect.orElseSucceed(recent, () => []),
    (all) => {
      const taken = new Set(all.map(({ name }) => name));
      let name = `${base}.rdl`;
      for (let count = 2; taken.has(name); count += 1) name = `${base}-${count}.rdl`;
      return name;
    },
  );
}

/** The page: at most one open file, and what the user chose for all files. */
export class Workbench {
  session = $state.raw<Session>();
  /** The file that the browser could not read. */
  unread = $state.raw<Fact>();
  /** Shows that a file takes long to open. */
  waiting = $state.raw<Fact>();
  /** How many files ended after the page showed the list, which changes with that. */
  ended = $state(0);
  /** Whether the document from before a reload is on its way. */
  isRestoring = $state(true);
  proportional = $state(false);
  isDark = $state(false);
  /** Whether the buttons work. The page has its first paint before that. */
  isReady = $state(false);
  focusNew = false;

  /** The file that is on its way. Only the last one opens. */
  #opening: Fiber.Fiber<void> | undefined;
  /** The files that still end, because a save runs. */
  readonly #ending = new Set<DocumentId>();

  /** Gives the text each value that the user typed. An edit of a large map takes some seconds. */
  #settle({ editing, files, view }: Session) {
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const fact = waitingFact("Saving", view.name);
        return { fact, timer: setTimeout(() => files.tell(fact), SLOW) };
      }),
      () => Effect.interruptible(Effect.promise(() => editing.settleDraft())),
      ({ fact, timer }) =>
        Effect.sync(() => {
          clearTimeout(timer);
          if (files.answer === fact) files.closeAnswer();
        }),
    );
  }

  /**
   * Closes the open file, whose edits stay in the list of files. If the text cannot have a value
   * that the user typed, or the browser cannot store the text, the user decides. Returns whether the
   * page can go on.
   */
  readonly #leave = Effect.gen({ self: this }, function* () {
    const { session } = this;
    if (!session) return true;
    const isSettled = yield* this.#settle(session);
    const isStored = Effect.isSuccess(Effect.timeout(session.flush, PATIENCE));
    const isSafe = isSettled && (!session.view.edited || (yield* isStored));
    if (!isSafe && !globalThis.confirm("Discard edits?")) return false;
    const { id } = session.view;
    this.#ending.add(id);
    const end = Effect.sync(() => {
      this.#ending.delete(id);
      this.ended += 1;
    });
    const closing = yield* Effect.forkDetach(Effect.ensuring(session.close, end), {
      startImmediately: true,
    });
    yield* Effect.ignore(Effect.timeout(Fiber.join(closing), PATIENCE));
    return true;
  });

  /** The page shows the closed file until the next one is ready. */
  readonly #replace = Effect.fnUntraced(
    { self: this },
    function* (opening: Opening & { focusNew?: boolean }) {
      if (!(yield* this.#leave)) return;
      this.unread = undefined;
      this.focusNew = opening.focusNew === true;
      this.session = yield* this.#whileWaiting(
        opening,
        Effect.interruptible(openSession(opening)),
      ).pipe(
        Effect.onError(() => Effect.sync(() => (this.session = undefined))),
        Effect.tapError((error) => this.#refuse(opening.name, reasonOf(error))),
      );
    },
    Effect.uninterruptible,
  );

  #refuse(name: string, reason: Reason) {
    return Effect.sync(() => {
      const fact = unreadFact(name, reason);
      if (this.session) this.session.files.tell(fact);
      else this.unread = fact;
    });
  }

  /** A document that this tab still saves opens after that. */
  #whileWaiting<A, E>({ name, source }: Opening, work: Effect.Effect<A, E>) {
    const isSaving = typeof source === "string" && this.#ending.has(source);
    return Effect.acquireUseRelease(
      Effect.sync(() =>
        setTimeout(() => {
          this.waiting = waitingFact(isSaving ? "Saving" : "Opening", name);
        }, SLOW),
      ),
      () => work,
      (timer) =>
        Effect.sync(() => {
          clearTimeout(timer);
          this.waiting = undefined;
        }),
    );
  }

  #go<E>(next: Effect.Effect<void, E>) {
    const before = this.#opening;
    this.#opening = Effect.runFork(
      Effect.andThen(before ? Fiber.interrupt(before) : Effect.void, Effect.ignore(next)),
    );
  }

  #open<E>(reading: Effect.Effect<Opening, E>) {
    this.#go(Effect.flatMap(reading, this.#replace));
  }

  /** Goes on with the document that this tab had before a reload. */
  restore = () => {
    const tab = remembered();
    const mine = Effect.flatMap(recent, (all) =>
      Effect.fromNullishOr(all.find(({ id }) => id === tab?.id)),
    );
    const opening = Effect.map(mine, ({ id, name }) => ({
      name,
      source: id,
      recovers: tab?.hasLeft === false,
    }));
    const done = Effect.sync(() => (this.isRestoring = false));
    this.#go(Effect.ensuring(tab ? Effect.flatMap(opening, this.#replace) : Effect.void, done));
  };

  /** Goes back to the list of files. */
  close() {
    this.#go(
      Effect.map(this.#leave, (hasLeft) => {
        if (!hasLeft) return;
        this.session = undefined;
        forget();
      }).pipe(Effect.uninterruptible),
    );
  }

  open(id: DocumentId, name: string) {
    this.#open(Effect.succeed({ name, source: id, reads: true }));
  }

  create(focusNew = false) {
    this.#open(
      Effect.map(freeName("new"), (name) => ({
        name,
        source: { newFile: name },
        focusNew,
      })),
    );
  }

  /** Without a permission for the clipboard, the user can paste in the empty source. */
  paste(
    reading = Effect.orElseSucceed(
      Effect.tryPromise(() => navigator.clipboard.readText()),
      () => "",
    ),
  ) {
    this.#open(
      Effect.zipWith(reading, freeName("untitled"), (pasted, name) => ({
        name,
        source: { newFile: name },
        pasted: pasted.trim() ? pasted : "",
      })),
    );
  }

  pick() {
    Effect.runFork(
      pick.pipe(
        Effect.map((source) => this.#read(source)),
        Effect.catchTags({
          Cancelled: () => Effect.void,
          FileError: ({ reason }) => this.#refuse("", reason),
        }),
      ),
    );
  }

  drop(items: DataTransferItemList) {
    Effect.runFork(Effect.map(dropped(items), (source) => source && this.#read(source)));
  }

  /** Reads the file first, because one that cannot open must not close another one. */
  #read(source: FileSystemFileHandle | File) {
    const { name } = source;
    const refuse = ({ reason }: FileError) => this.#refuse(name, reason);
    const readable = Effect.tapError(check(source), refuse);
    this.#open(Effect.as(readable, { name, source, recovers: true }));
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
