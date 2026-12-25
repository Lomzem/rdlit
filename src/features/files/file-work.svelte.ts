import { Effect, Result } from "effect";
import {
  difference,
  FileError,
  InUse,
  type Change,
  type Document,
  type View,
} from "#features/documents";
import { Comparison } from "./comparison.svelte.ts";
import { factOf, type Act, type Attempt, type Fact, type TakeOver } from "./facts.ts";

/** A save that ends sooner shows nothing. */
const SLOW = 250;

type Saving = Effect.Effect<
  "written" | "copied" | "downloaded",
  Effect.Error<ReturnType<Document["save"]>>
>;

/** What the user does with the file of one open document, and what came of it. */
export class FileWork {
  readonly #document: Document;
  #view: View;
  #attempt = $state.raw<Attempt>({ is: "none" });
  #takeOver = $state.raw<TakeOver>("none");
  #isRecovered = $state(false);
  /** What happened to another file. */
  #told = $state.raw<Fact>();
  #retry: () => void = () => this.save();
  /** How often a reading tab refused to type, so that the page can show each time. */
  refusals = $state(0);
  #isComparing = $state(false);
  /**
   * Puts a value that the user still types into the text. False means that the value is wrong and
   * stays in its box, and then the file stays as it is.
   */
  settleDraft: () => boolean | Promise<boolean> = () => true;

  /** `isRecovered` means that the user does not expect the edits that the document has. */
  constructor(document: Document, isRecovered: boolean) {
    this.#document = document;
    this.#view = $state.raw(document.view());
    this.#isRecovered = isRecovered && this.#view.edited;
    document.subscribe(({ view }) => {
      this.#view = view;
      if (view.access === "write") this.#takeOver = "none";
    });
  }

  readonly fact = $derived.by(
    () =>
      this.#told ??
      factOf({
        view: this.#view,
        attempt: this.#attempt,
        takeOver: this.#takeOver,
        isRecovered: this.#isRecovered,
        hasBase: this.#document.base() !== undefined,
      }),
  );
  readonly #conflict = $derived.by(() => this.#view.conflict);
  readonly #revision = $derived.by(() => this.#view.revision);
  /** Begins again if one of the two texts changes, because the choices are about both. */
  readonly comparison = $derived.by(() => {
    if (!this.#isComparing || this.#revision < 0) return undefined;
    const { text, base } = this.#document;
    const theirs = this.#conflict?.theirs ?? (this.#isRecovered ? base() : undefined);
    if (theirs === undefined) return undefined;
    return new Comparison(text(), theirs, this.#conflict?.modified);
  });
  readonly canSave = $derived.by(
    () => this.#view.access === "write" && this.#attempt.is !== "saving",
  );
  readonly verb = $derived.by(() => (this.#view.savesTo === "download" ? "Download" : "Save"));

  /** A reading tab shows why it saves nothing, and a conflict needs a choice first. */
  save() {
    if (this.#view.access !== "write") this.refuse();
    else if (this.#view.conflict) this.compare();
    else void this.#run(() => this.#document.save());
  }

  saveElsewhere() {
    void this.#run(() => this.#document.save("elsewhere"));
  }

  /** Another tab writes, so this one takes no typing. */
  refuse() {
    this.refusals += 1;
  }

  tell(fact: Fact) {
    this.#told = fact;
  }

  look() {
    Effect.runSync(this.#document.look);
  }

  act(act: Act) {
    const acts: Readonly<Record<Act, () => unknown>> = {
      retry: this.#retry,
      "take-over": () => this.#write(),
      compare: () => this.compare(),
      reload: () => this.#goOnWith(this.#view.conflict?.theirs),
      copy: () => this.#run(() => Effect.as(this.#document.saveCopy, "downloaded" as const)),
      discard: () => this.#goOnWith(this.#document.base()),
      keep: () => (this.#isRecovered = false),
    };
    acts[act]();
  }

  /** Shows the other version of the file beside the text. */
  compare() {
    this.#isComparing = true;
  }

  /** Takes what the user chose from the disk. The rest stays an edit of that version. */
  applyComparison() {
    const { comparison } = this;
    this.closeComparison();
    if (comparison) this.#resolve(comparison.changes);
  }

  closeComparison() {
    this.#isComparing = false;
  }

  /** Whether there was something that the user only had to see. */
  dismiss() {
    const isSeen = this.#attempt.is === "refused" || this.#attempt.is === "copied";
    if (this.comparison) this.closeComparison();
    else if (this.#told) this.#told = undefined;
    else if (isSeen) this.#attempt = { is: "none" };
    else if (!this.#isRecovered) return false;
    else this.#isRecovered = false;
    return true;
  }

  #goOnWith(text: string | undefined) {
    if (text === undefined) return;
    this.#resolve(difference(this.#document.text(), text));
  }

  #resolve(changes: readonly Change[]) {
    this.#isRecovered = false;
    Effect.runFork(Effect.ignore(this.#document.resolve(changes, this.#view.conflict)));
  }

  async #write() {
    if (this.#takeOver === "asking") return;
    this.#takeOver = "asking";
    const answer = await Effect.runPromise(Effect.result(this.#document.takeOver));
    this.#takeOver = Result.isSuccess(answer) ? "none" : answer.failure.reason;
  }

  async #run(work: () => Saving) {
    if (this.#attempt.is === "saving") return;
    this.#retry = () => void this.#run(work);
    this.#told = undefined;
    this.#attempt = { is: "saving", isSlow: false };
    // While a dialog of the browser is open, the page has no focus, and nothing is slow yet.
    const slow = setInterval(() => {
      if (document.hasFocus()) this.#attempt = { is: "saving", isSlow: true };
    }, SLOW);
    const isSettled = await this.settleDraft();
    this.#attempt = isSettled ? await this.#save(work()) : { is: "none" };
    clearInterval(slow);
  }

  #save(saving: Saving): Promise<Attempt> {
    const none: Attempt = { is: "none" };
    return Effect.runPromise(
      Effect.match(saving, {
        onSuccess: (outcome) => {
          if (outcome === "written") this.#isRecovered = false;
          return outcome === "copied" ? { is: "copied" } : none;
        },
        // The view shows a conflict and another writer by itself.
        onFailure: (failure): Attempt => {
          if (failure instanceof FileError) return { is: "refused", cause: failure };
          return failure instanceof InUse ? { is: "refused", cause: "in-use" } : none;
        },
      }),
    );
  }
}
