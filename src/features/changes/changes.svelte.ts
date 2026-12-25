import type { Scope } from "effect";
import type { Base, Reviewed, Reverting, Settle } from "#features/compile";
import { canChooseRepository } from "#features/base";
import { Choice } from "./choice.svelte.ts";
import type { Many, Named } from "./offers.svelte.ts";
import { KINDS, type Kind, type Older } from "./older.ts";
import { Review } from "./review.svelte.ts";
import { Undoing } from "./undoing.svelte.ts";

export interface ChangesHost {
  /** The name of the open file. */
  readonly name: () => string;
  readonly saved: () => string | undefined;
  readonly file: () => FileSystemFileHandle | undefined;
  readonly compareWith: (bases: readonly Base[]) => void;
  readonly reviewed: () => ReadonlyMap<Base, Reviewed>;
  readonly canRevert: () => boolean;
  readonly revert: (reverting: Reverting, settle: Settle) => boolean;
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
  readonly kind: Kind;
  readonly detail: string;
  /** The text, once the page has it. */
  readonly older: Older | undefined;
  /** Without a text of a branch or a tag, this shows all of them. */
  readonly choose: () => void;
  /** Shows the other versions of its kind, if there are any. */
  readonly toggle: (() => void) | undefined;
}

/** The comparison of the open file with an older text. */
export class Changes {
  readonly #host: ChangesHost;
  readonly choice: Choice;
  readonly review: Review;
  readonly undoing: Undoing;
  screen = $state<Screen>("closed");

  constructor(host: ChangesHost) {
    this.#host = host;
    this.choice = new Choice(host);
    this.review = new Review(() => this.comparison);
    this.undoing = new Undoing({
      comparison: () => this.comparison,
      review: this.review,
      canRevert: host.canRevert,
      revert: host.revert,
    });
  }

  /** Follows the file, for example after a save. */
  follow() {
    this.choice.follow();
  }

  /** Follows the repository, which can change while the user is elsewhere. */
  refresh() {
    this.choice.refresh();
  }

  readonly comparison = $derived.by(() => this.choice.comparisonOf(this.choice.current));

  get name() {
    return this.#host.name();
  }

  get isOpen() {
    return this.screen !== "closed";
  }

  /** Whether it has something to tell or to ask below its rows. */
  get hasStrip() {
    const { reading, trouble } = this.choice;
    const isTold = (reading ?? trouble ?? this.undoing.refusal) !== undefined;
    return this.screen === "versions" || (this.isOpen && isTold);
  }

  get canGoToBreak() {
    return (this.comparison?.breaking ?? 0) > 0;
  }

  open(screen: Exclude<Screen, "closed">) {
    if (!this.isOpen) this.#host.leave();
    this.#show(screen);
  }

  #show(screen: Screen) {
    if (screen !== "closed") this.choice.refresh();
    if (screen === "versions") this.choice.offer();
    else if (this.screen === "versions") this.choice.endOffer();
    this.screen = screen;
  }

  /** The versions that the user can choose. HEAD without a text yet gets it in the click. */
  readonly versions = $derived.by((): readonly Offer[] => {
    const { versions, repository, offers } = this.choice;
    const listed = versions.map((older): Offer => {
      const { kind, name, detail } = older;
      return {
        kind,
        detail: kind === "head" || kind === "saved" ? detail : name,
        older,
        choose: () => this.#choose(() => this.choice.choose(older)),
        toggle: offers.isLong(kind) ? () => offers.toggle(kind) : undefined,
      };
    });
    const isListed = (kind: Kind) => versions.some((older) => older.kind === kind);
    const others = offers.kinds
      .filter((kind) => !isListed(kind))
      .map((kind): Offer => {
        const toggle = () => offers.toggle(kind);
        return { kind, detail: "—", older: undefined, choose: toggle, toggle };
      });
    const all = [...listed, ...others].toSorted(
      (one, other) => KINDS.indexOf(one.kind) - KINDS.indexOf(other.kind),
    );
    if (!this.#host.file() || !canChooseRepository || isListed("head")) return all;
    if (repository && !this.choice.needsPermission) return all;
    const choose = () =>
      this.#choose(() => (repository ? this.choice.allow() : this.choice.openRepository()));
    const detail = repository ? "Allow…" : "Folder…";
    return [...all, { kind: "head", detail, older: undefined, choose, toggle: undefined }];
  });

  #choose(run: () => void) {
    run();
    this.#show("changes");
  }

  chooseNamed(kind: Many, named: Named) {
    this.#choose(() => this.choice.chooseNamed(kind, named));
  }

  compareWithFile(file: File) {
    this.#choose(() => this.choice.chooseFile(file));
  }

  compareWithPaste(text: string) {
    this.#choose(() => this.choice.choosePaste(text));
  }

  /** What the page compares with, or tried to. */
  get baseName() {
    return this.shownText?.name ?? "—";
  }

  /** The older text that the page shows: the one with an error, or else the compared one. */
  get shownText() {
    return this.choice.trouble?.older ?? this.choice.current;
  }

  /** Where the first error of the older text is. */
  get issueAt() {
    return this.choice.trouble?.at;
  }

  /** Without a version to compare with, the list of them is the first step. */
  toggle() {
    if (this.isOpen) this.close();
    else this.open(this.choice.current || this.choice.trouble ? "changes" : "versions");
  }

  /** Goes away for another view, which has its own place. */
  hide() {
    this.#show("closed");
  }

  /** The register in the current map with the focus or with its details, or -1. */
  get node() {
    const { focusedPlace, list, openRow } = this.review;
    const row = focusedPlace < 0 ? openRow : list.rowAt(focusedPlace);
    return this.comparison?.node(row) ?? -1;
  }

  close() {
    if (!this.isOpen) return;
    this.#show("closed");
    this.#host.comeBack();
  }

  /** One step out: a refusal, the open register, what covers the list, and then the list. */
  escape() {
    if (this.undoing.refusal) this.undoing.forget();
    else if (this.screen !== "changes") {
      if (this.choice.current) this.#show("changes");
      else this.close();
    } else if (this.review.openRow >= 0)
      void this.review.toggle(this.review.list.placeOf(this.review.openRow));
    else this.close();
  }

  /** Goes to the register of the row with the focus. One that is gone shows its details. */
  openFocused() {
    const { focusedPlace } = this.review;
    if (focusedPlace < 0) return;
    if (this.node < 0) void this.review.toggle(focusedPlace);
    else this.openRegister(this.review.list.rowAt(focusedPlace));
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
