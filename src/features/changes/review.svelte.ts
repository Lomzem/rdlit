import { tick } from "svelte";
import type { Comparison } from "#features/compile";
import { loadFonts, measureIn } from "#lib/ui/measure.ts";
import { ChangeList, type Heights } from "./list.ts";

const DESKTOP: Heights = { row: 61, group: 109 };
const PHONE: Heights = { row: 74, group: 102 };
const ROWS_AROUND = 4;
/** What the details leave above the first row in view. */
const MARGIN = 12;

export type Step = "next" | "previous" | "first" | "last";

/** The button for the other changes has no row, so it needs a key of its own. */
const OTHERS = "";

/** The list of the changed registers: which one is open, and which one has the focus. */
export class Review {
  readonly #comparison: () => Comparison | undefined;
  /** By their keys, because a new comparison gives other numbers to the rows. */
  #open = $state<string>();
  #focused = $state<string>();
  showsOthers = $state(false);
  detailsHeight = $state(0);
  scrollTop = $state(0);
  viewHeight = $state(0);
  width = $state(0);
  nameWidth = $state(0);
  barWidth = $state(0);
  #fontsLoaded = $state(false);
  #viewport: HTMLElement | undefined;

  constructor(comparison: () => Comparison | undefined) {
    this.#comparison = comparison;
  }

  readonly comparison = $derived.by(() => this.#comparison());
  readonly phone = $derived(this.width < 720);
  readonly heights = $derived(this.phone ? PHONE : DESKTOP);
  readonly isNarrow = $derived(this.width <= 1160);
  readonly openRow = $derived.by(() => this.#rowOf(this.#open));
  readonly list = $derived.by(
    () =>
      new ChangeList({
        heights: this.heights,
        size: this.comparison?.size ?? 0,
        breaking: this.comparison?.breaking ?? 0,
        showsOthers: this.showsOthers,
        open: this.openRow,
        detailsHeight: this.detailsHeight,
      }),
  );
  readonly #first = $derived.by(() => Math.max(0, this.list.at(this.scrollTop) - ROWS_AROUND));
  readonly #end = $derived.by(() =>
    Math.min(this.list.length, this.list.at(this.scrollTop + this.viewHeight) + ROWS_AROUND),
  );
  /** The places with an element. The one with the focus stays, or the focus would go to the page. */
  readonly places = $derived.by(() => {
    const [first, end] = [this.#first, this.#end];
    const shown = Array.from({ length: end - first }, (_, index) => first + index);
    const kept = this.focusedPlace;
    if (kept < 0 || kept >= this.list.length || (first <= kept && kept < end)) return shown;
    return kept < first ? [kept, ...shown] : [...shown, kept];
  });
  readonly focusedPlace = $derived.by(() => {
    if (this.#focused === OTHERS) return this.list.group;
    const row = this.#rowOf(this.#focused);
    return row < 0 ? -1 : this.list.placeOf(row);
  });
  readonly measureName = $derived.by(() => this.#measure(this.phone || this.isNarrow ? 15 : 17));
  readonly measureFact = $derived.by(() => this.#measure(this.phone ? 13 : 14));

  #measure(size: number) {
    return this.#fontsLoaded
      ? measureIn("label", size)
      : (text: string) => text.length * size * 0.55;
  }

  attach = (viewport: HTMLElement) => {
    this.#viewport = viewport;
    this.width = innerWidth;
    void loadFonts().then(() => (this.#fontsLoaded = true));
    viewport.scrollTop = this.scrollTop;
    return () => (this.#viewport = undefined);
  };

  #rowOf(key: string | undefined) {
    const { comparison } = this;
    if (!comparison || key === undefined || key === OTHERS) return -1;
    return comparison.find(key);
  }

  focus(place: number) {
    const row = this.list.rowAt(place);
    this.#focused = row < 0 ? OTHERS : this.comparison?.key(row);
  }

  async #scrollTo(top: number) {
    await tick();
    if (!this.#viewport) return;
    this.#viewport.scrollTop = top;
    this.scrollTop = this.#viewport.scrollTop;
    await tick();
  }

  /** Gives the focus to a place, and scrolls if it is not in view. */
  async show(place: number) {
    this.focus(place);
    const top = this.list.top(place);
    const end = top + (place === this.list.group ? this.heights.group : this.heights.row);
    if (top < this.scrollTop || end > this.scrollTop + this.viewHeight) {
      await this.#scrollTo(Math.max(0, top - MARGIN));
    }
    await tick();
    document.getElementById(`change-${this.list.rowAt(place)}`)?.focus({ preventScroll: true });
  }

  async step(step: Step) {
    const last = this.list.length - 1;
    if (last < 0) return;
    const place = this.focusedPlace < 0 ? this.list.at(this.scrollTop) : this.focusedPlace;
    if (step === "first") await this.show(0);
    else if (step === "last") await this.show(last);
    else if (this.focusedPlace < 0) await this.show(place);
    else await this.show(Math.max(0, Math.min(last, place + (step === "next" ? 1 : -1))));
  }

  /** Opens or closes a row, or the button at this place. The row stays where it is on the screen. */
  async toggle(place: number) {
    const row = this.list.rowAt(place);
    const { scrollTop } = this;
    const before = this.list.top(place);
    this.focus(place);
    if (row < 0) {
      this.showsOthers = !this.showsOthers;
      if (!this.showsOthers && this.openRow >= this.list.group) this.close();
    } else if (this.openRow === row) this.close();
    else this.#open = this.comparison?.key(row);
    await tick();
    const after = this.list.placeOf(row);
    const top = this.list.top(row < 0 ? place : after);
    let target = scrollTop + top - before;
    if (row >= 0 && this.openRow === row) {
      target = Math.max(target, Math.min(top, this.list.bottom(after) - this.viewHeight));
    }
    await this.#scrollTo(target);
    document.getElementById(`change-${row}`)?.focus({ preventScroll: true });
  }

  /** Opens a row that another part of the page names. */
  async open(row: number) {
    if (this.openRow !== row) await this.toggle(this.list.placeOf(row));
    await this.show(this.list.placeOf(row));
  }

  /** Keeps the open row in view after an edit, or goes to the row that has its place now. */
  async settle(place: number) {
    const { comparison, openRow } = this;
    if (openRow >= 0) {
      if (openRow >= (comparison?.breaking ?? 0)) this.showsOthers = true;
      await this.show(this.list.placeOf(openRow));
      return;
    }
    this.close();
    if (this.list.length > 0) await this.show(Math.min(place, this.list.length - 1));
    else document.getElementById("changes")?.focus();
  }

  close() {
    this.#open = undefined;
  }

  /** The next register with a breaking change, and after the last one the first. */
  async nextBreak() {
    const breaking = this.comparison?.breaking ?? 0;
    if (breaking === 0) return;
    const open = this.openRow < breaking ? this.openRow : -1;
    await this.open((open + 1) % breaking);
  }

  /** Follows a register that gets another name. */
  rename(from: string, to: string) {
    if (this.#open === `+${from}`) this.#open = `+${to}`;
    if (this.#focused === `+${from}`) this.#focused = `+${to}`;
  }
}
