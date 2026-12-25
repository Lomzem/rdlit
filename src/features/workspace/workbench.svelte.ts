import { Data, Effect } from "effect";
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
    Effect.runFork(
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
    Effect.runFork(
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
