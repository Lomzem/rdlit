import type { Scope } from "effect";
import type { Base, Reviewed } from "#features/compile";
import { canChooseRepository } from "#features/base";
import { Choice, type Older } from "./choice.svelte.ts";
import { Review } from "./review.svelte.ts";

export interface ChangesHost {
  /** The name of the open file. */
  readonly name: () => string;
  readonly saved: () => string | undefined;
  readonly file: () => FileSystemFileHandle | undefined;
  readonly compareWith: (bases: readonly Base[]) => void;
  readonly reviewed: () => ReadonlyMap<Base, Reviewed>;
  /** Shows a register of the current map, open. */
  readonly openRegister: (node: number) => void;
  /** Leaves the place where the user is, before the changes take it. */
  readonly leave: () => void;
  /** Goes back to that place. */
  readonly comeBack: () => void;
  readonly scope: Scope.Scope;
}

/**
 * - `versions`: the texts to compare with.
 * - `older`: the text of the version on the left side.
 * - `paste`: a box for a text from elsewhere.
 */
export type Screen = "closed" | "changes" | "versions" | "older" | "paste";

/** A row of the list of versions. */
export interface Offer {
  readonly label: string;
  readonly detail: string;
  /** The text, once the page has it. */
  readonly older: Older | undefined;
  readonly choose: () => void;
}

const LABELS: Readonly<Record<Older["kind"], string>> = {
  saved: "Last save",
  head: "HEAD",
  branch: "Branch",
  tag: "Tag",
  commit: "Commit",
  file: "File",
  paste: "Paste",
};

/** The comparison of the open file with an older text. */
export class Changes {
  readonly #host: ChangesHost;
  readonly choice: Choice;
  readonly review: Review;
  screen = $state<Screen>("closed");

  constructor(host: ChangesHost) {
    this.#host = host;
    this.choice = new Choice(host);
    this.review = new Review(() => this.comparison);
  }

  start() {
    this.choice.start();
  }

  readonly comparison = $derived.by(() => this.choice.comparisonOf(this.choice.current));

  get name() {
    return this.#host.name();
  }

  get isOpen() {
    return this.screen !== "closed";
  }

  get canGoToBreak() {
    return (this.comparison?.breaking ?? 0) > 0;
  }

  open(screen: Exclude<Screen, "closed">) {
    if (!this.isOpen) this.#host.leave();
    this.#show(screen);
  }

  #show(screen: Screen) {
    if (screen === "versions") this.choice.offer();
    else if (this.screen === "versions") this.choice.endOffer();
    this.screen = screen;
  }

  /** The versions that the user can choose. One without a text yet gets it in the click. */
  readonly versions = $derived.by((): readonly Offer[] => {
    const { saved, current, offered, repository } = this.choice;
    const known = [saved, ...offered, ...(current && !offered.includes(current) ? [current] : [])];
    const shown = [...new Set(known)].filter((older) => older !== undefined);
    const offers = shown.map((older) => ({
      label: LABELS[older.kind],
      detail: older.kind === "head" || older.kind === "saved" ? older.detail : older.name,
      older,
      choose: () => this.#choose(older),
    }));
    if (!this.#host.file() || !canChooseRepository || shown.some(({ kind }) => kind === "head")) {
      return offers;
    }
    const choose = () => {
      if (repository) this.choice.allow();
      else this.choice.openRepository();
      this.#show("changes");
    };
    return [...offers, { label: "HEAD", detail: "Folder…", older: undefined, choose }];
  });

  #choose(older: Older) {
    this.choice.choose(older);
    this.#show("changes");
  }

  compareWithFile(file: File) {
    this.choice.chooseFile(file);
    this.#show("changes");
  }

  compareWithPaste(text: string) {
    this.choice.choosePaste(text);
    this.#show("changes");
  }

  /** The older text that the page shows: the one with an error, or else the compared one. */
  get shownText() {
    return this.choice.trouble?.older ?? this.choice.current;
  }

  /** Brings the first error of the older text into view. */
  showIssue(box: HTMLTextAreaElement) {
    const at = this.choice.trouble?.at;
    box.focus();
    if (at === undefined) return;
    box.setSelectionRange(at, at + 1);
    const line = box.value.slice(0, at).split("\n").length;
    box.scrollTop = (line - 3) * 24;
  }

  /** Without a version to compare with, the list of them is the first step. */
  toggle() {
    if (this.isOpen) this.close();
    else this.open(this.choice.current || this.choice.trouble ? "changes" : "versions");
  }

  close() {
    if (!this.isOpen) return;
    this.#show("closed");
    this.#host.comeBack();
  }

  /** One step out: the open register, then what covers the list, and then the list. */
  escape() {
    if (this.screen !== "changes") {
      if (this.choice.current) this.#show("changes");
      else this.close();
    } else if (this.review.openRow >= 0)
      void this.review.toggle(this.review.list.placeOf(this.review.openRow));
    else this.close();
  }

  openRegister(row: number) {
    const node = this.comparison?.row(row).after ?? -1;
    if (node < 0) return;
    this.#show("closed");
    this.#host.openRegister(node);
  }

  nextBreak() {
    if (this.screen === "changes") return this.review.nextBreak();
    return undefined;
  }
}
