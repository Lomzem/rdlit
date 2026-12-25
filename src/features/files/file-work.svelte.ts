import { Effect, Result } from "effect";
import {
  difference,
  FileError,
  InUse,
  type Change,
  type Document,
  type View,
} from "#features/documents";
import { SLOW } from "#lib/slow.ts";
import { Comparison } from "./comparison.svelte.ts";
import {
  answerOf,
  factOf,
  tells,
  type Act,
  type Attempt,
  type Cause,
  type Fact,
  type TakeOver,
} from "./facts.ts";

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
  #isSlow = $state(false);
  #retry: () => void = () => this.save();
  /** How often the strip already had the reason for a refusal, so that the page can show each time. */
  refusals = $state(0);
  /** Nothing while the user compares nothing. */
  comparison = $state.raw<Comparison>();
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
    document.subscribe(({ view, changes }) => {
      this.#follow(view);
      if (changes.length > 0) this.#forget();
    });
    setTimeout(() => (this.#isSlow = true), SLOW);
  }

  readonly fact = $derived.by(() =>
    factOf({
      view: this.#view,
      takeOver: this.#takeOver,
      isRecovered: this.#isRecovered,
      hasBase: this.#document.base() !== undefined,
      isSlow: this.#isSlow,
    }),
  );
  /** What came of the last thing that the user did. */
  readonly answer = $derived.by(() => answerOf(this.#attempt, this.#view.name));
  readonly canSave = $derived.by(
    () => this.#view.access === "write" && this.#attempt.is !== "saving",
  );
  readonly verb = $derived.by(() => (this.#view.savesTo === "download" ? "Download" : "Save"));

  #follow(view: View) {
    const before = this.#view;
    this.#view = view;
    if (view.access === "write") this.#takeOver = "none";
    if (before.edited && !view.edited) this.#isRecovered = false;
    if (this.#attempt.is === "refused" && isOver(this.#attempt.cause, before, view))
      this.#attempt = { is: "none" };
    this.#compareAgain();
  }

  /** What a command said about the text from before is old. */
  #forget() {
    if (this.#attempt.is === "told" && !this.#attempt.fact.isWaiting) this.closeAnswer();
  }

  /** A reading tab shows why it saves nothing, and a conflict needs a choice first. */
  save() {
    if (this.#view.access !== "write") this.refuse();
    else if (this.#view.conflict) this.#choose();
    else void this.#run(() => this.#document.save());
  }

  saveElsewhere() {
    void this.#run(() => this.#document.save("elsewhere"));
  }

  /** Another tab writes, so this one takes no typing. */
  refuse() {
    this.#showAgain();
  }

  #showAgain() {
    this.refusals += 1;
  }

  /** Tells what came of another command. A save that still runs has its own answer. */
  tell(fact: Fact) {
    if (this.#attempt.is !== "saving") this.#attempt = { is: "told", fact };
  }

  look() {
    Effect.runSync(this.#document.look);
  }

  /** Asks the user for the file, if the browser has to. */
  read() {
    Effect.runFork(this.#document.read);
  }

  act(act: Act) {
    const acts: Readonly<Record<Act, () => unknown>> = {
      retry: this.#retry,
      "take-over": () => this.#write(),
      compare: () => this.compare(),
      reload: () => this.#goOnWith(() => this.#view.conflict?.theirs),
      copy: () => this.#run(() => Effect.as(this.#document.saveCopy, "downloaded" as const)),
      discard: () => this.#goOnWith(() => this.#document.base()),
      keep: () => (this.#isRecovered = false),
      read: () => this.read(),
      elsewhere: () => this.saveElsewhere(),
    };
    acts[act]();
  }

  /** The other version of the text, if the user has a choice about one. */
  get #theirs() {
    if (this.#view.access !== "write") return undefined;
    return this.#view.conflict?.theirs ?? (this.#isRecovered ? this.#document.base() : undefined);
  }

  /** The user can be in the middle of the choices. */
  #choose() {
    if (!this.comparison) void this.compare();
  }

  /** Shows the other version of the file beside the text. */
  async compare() {
    if (await this.settleDraft()) this.#compare();
  }

  #compare() {
    this.closeComparison();
    const theirs = this.#theirs;
    if (theirs === undefined) return;
    const time = this.#view.conflict?.modified;
    this.comparison = new Comparison({ mine: this.#document.text(), theirs, time });
  }

  /** Begins again if one of the two texts changes, because the choices are about both. */
  #compareAgain() {
    if (!this.comparison) return;
    const { mine, theirs } = this.comparison.versions;
    if (theirs !== this.#theirs || mine !== this.#document.text()) this.#compare();
  }

  /** Takes what the user chose from the disk. The rest stays an edit of that version. */
  async applyComparison() {
    const { comparison } = this;
    // With a value from the map, the text is another one, and the choices begin again.
    if (!(await this.settleDraft()) || this.comparison !== comparison) return;
    const changes = comparison?.changes;
    this.closeComparison();
    if (changes) this.#resolve(changes);
  }

  closeComparison() {
    this.comparison?.stop();
    this.comparison = undefined;
  }

  closeAnswer() {
    if (this.#attempt.is !== "saving") this.#attempt = { is: "none" };
  }

  /** Whether there was something that the user only had to see. */
  dismiss() {
    if (this.comparison) this.closeComparison();
    else if (this.answer) this.closeAnswer();
    else if (!this.#isRecovered) return false;
    else this.#isRecovered = false;
    return true;
  }

  /** The step before it has each value that the user typed, so that Undo gives them back. */
  async #goOnWith(version: () => string | undefined) {
    const text = (await this.settleDraft()) ? version() : undefined;
    if (text === undefined) return;
    this.#resolve(difference(this.#document.text(), text));
  }

  #resolve(changes: readonly Change[]) {
    const { conflict } = this.#view;
    this.#isRecovered = false;
    Effect.runFork(Effect.ignore(this.#document.resolve(changes, conflict)));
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
          if (failure instanceof FileError) {
            if (!tells(this.fact, failure)) return { is: "refused", cause: failure };
            this.#showAgain();
          }
          return failure instanceof InUse ? { is: "refused", cause: "in-use" } : none;
        },
      }),
    );
  }
}

/** Whether a refusal is old: the file has the text, another tab writes, or a look says the same. */
function isOver(cause: Cause, before: View, now: View) {
  if (cause !== "in-use" && cause.emptied) return false;
  const isSaved = before.edited && !now.edited;
  const isKnown = cause !== "in-use" && now.unread === cause.reason;
  return isSaved || now.access !== "write" || isKnown;
}
