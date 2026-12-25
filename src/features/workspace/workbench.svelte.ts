import { Data, Effect, Fiber } from "effect";
import { prefer, preference } from "./preferences.ts";
import { Session, type OpenFile } from "./session.svelte.ts";

type Theme = "light" | "dark";

class FileNotRead extends Data.TaggedError("FileNotRead")<{ readonly name: string }> {}

/** The page: at most one open file, and what the user chose for all files. */
export class Workbench {
  session = $state.raw<Session>();
  /** The file that the browser could not read. */
  unread = $state<string>();
  proportional = $state(false);
  isDark = $state(false);
  /** Whether the buttons work. The page has its first paint before that. */
  isReady = $state(false);

  /** The text that is on its way. Only the last one opens. */
  #reading: Fiber.Fiber<void> | undefined;

  #read(reading: Effect.Effect<void>) {
    if (this.#reading) Effect.runFork(Fiber.interrupt(this.#reading));
    this.#reading = Effect.runFork(reading);
  }

  open(file: OpenFile) {
    const { session } = this;
    if (session?.view.edited && !globalThis.confirm("Discard edits?")) return;
    session?.close();
    this.unread = undefined;
    this.session = new Session(file);
  }

  openSource(name: string, text = "") {
    this.open({ name, text, showSource: true });
  }

  /** Without a permission for the clipboard, the user can paste in the empty source. */
  paste() {
    const reading = Effect.tryPromise(() => navigator.clipboard.readText());
    this.#read(
      Effect.map(
        Effect.orElseSucceed(reading, () => ""),
        (text) => this.openSource("untitled.rdl", text),
      ),
    );
  }

  read(file: File | null | undefined) {
    if (!file) return;
    const { name } = file;
    const reading = Effect.tryPromise({
      try: () => file.text(),
      catch: () => new FileNotRead({ name }),
    });
    this.#read(
      Effect.match(reading, {
        onSuccess: (text) => this.open({ name, text, showSource: false }),
        onFailure: (failure) => (this.unread = failure.name),
      }),
    );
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
