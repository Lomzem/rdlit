import type { Declaration, Ending, MapEdit, Shared, Sheet } from "#features/compile";
import type { Place } from "#features/selection";
import {
  draftOf,
  enumTrial,
  mostIn,
  newDraft,
  nextValue,
  type EnumBox,
  type EnumContent,
  type EnumDraft,
  type EnumRow,
} from "./enum-draft.ts";

type WithoutPlace = Omit<Extract<MapEdit, { kind: "enum" }>, "at">;

/** What the form needs from the values around it. */
export interface EnumHost {
  readonly sheet: () => Sheet | undefined;
  readonly placeOf: (field: number) => { readonly node: number; readonly place: Place } | undefined;
  readonly send: (at: Declaration, edit: WithoutPlace, settle: (ending: Ending) => void) => void;
  /** Whether the form can come back for this register. */
  readonly shows: (node: number) => boolean;
  readonly focus: (field: number) => void;
  readonly refuse: (reason: string) => void;
}

interface Open {
  readonly draft: EnumDraft;
  readonly place: Place;
  readonly node: number;
  /** As the boxes of the other values name their field. */
  readonly box: { readonly field: number };
  /** Whether the user is done, so that also an empty box is wrong. */
  readonly isTried: boolean;
  /** Why the library did not take it. */
  readonly refusal?: string;
}

function isSame(one: EnumContent, other: EnumContent) {
  const isMember = ({ name, value }: EnumContent["members"][number], at: number) =>
    other.members[at]?.name === name && other.members[at].value === value;
  const isLong = one.members.length === other.members.length;
  return one.name === other.name && isLong && one.members.every(isMember);
}

/**
 * The form with the names and the values of one enum. The text gets all of them together, and until
 * then each step in the form has an undo of its own.
 */
export class EnumForm {
  readonly #host: EnumHost;
  #open = $state.raw<Open>();
  /** The older states, from the first one. */
  #before = $state.raw<readonly EnumDraft[]>([]);
  /** The box of the last step, because a word is one step and not one for each letter. */
  #last: EnumBox | undefined;

  constructor(host: EnumHost) {
    this.#host = host;
  }

  // Numbers, so that a letter in a box does not look for the other fields again.
  readonly #node = $derived(this.#open?.node ?? -1);
  readonly #field = $derived(this.#open?.box.field ?? -1);
  readonly #from = $derived(this.#open?.draft.from?.name);
  /** All fields that a change of the enum changes, or the ones that get the new one. */
  readonly shared = $derived.by((): Shared | undefined => {
    const [sheet, from] = [this.#host.sheet(), this.#from];
    if (!sheet || this.#node < 0) return undefined;
    const at = { node: this.#node, field: this.#field };
    if (from === undefined) return sheet.sharedBy(at, "encode");
    return { type: from, uses: sheet.withSameEnum(at) };
  });
  readonly #most = $derived.by(() => {
    const sheet = this.#host.sheet();
    return sheet && this.shared ? mostIn(sheet, this.shared.uses) : 0n;
  });
  readonly #trial = $derived.by(() => {
    const used = this.#host.sheet()?.enumNames ?? [];
    return this.#open ? enumTrial(this.#open.draft, { used, most: this.#most }) : {};
  });
  readonly #wrong = $derived.by(() => {
    const { wrong } = this.#trial;
    return wrong && (!wrong.isEmpty || this.#open?.isTried) ? wrong : undefined;
  });
  readonly error = $derived(this.#open?.refusal ?? this.#wrong?.error);
  readonly rows = $derived(this.#open?.draft.rows ?? []);
  readonly #next = $derived(this.#open && nextValue(this.rows, this.#most));
  readonly canAdd = $derived(this.#next !== undefined);
  readonly isTyped = $derived(this.#before.length > 0);
  readonly name = $derived(this.#open?.draft.name ?? "");

  /** Whether the form shows for a field, with -1 for the register. */
  isFor(node: number, field: number) {
    return this.#open?.node === node && this.#open.box.field === field;
  }

  get isOpen() {
    return this.#open !== undefined;
  }

  isWrong({ row, key }: EnumBox) {
    const wrong = this.#wrong;
    return wrong !== undefined && wrong.row === row && wrong.key === key;
  }

  /** Shows a new enum for a field, or the one that it has. */
  show(field: number, isNew: boolean) {
    const sheet = this.#host.sheet();
    const placed = this.#host.placeOf(field);
    if (!sheet || !placed) return;
    const at = { node: placed.node, field };
    const draft = isNew ? newDraft(sheet, at) : draftOf(sheet, at);
    this.#open = { draft, ...placed, box: { field }, isTried: false };
    this.#before = [];
    this.#last = undefined;
  }

  type({ row, key }: EnumBox, text: string) {
    const isMore = this.#last?.row === row && this.#last.key === key;
    const rows = this.rows.map((one, at) => (at === row ? { ...one, [key]: text } : one));
    this.#step(row < 0 ? { name: text } : { rows }, isMore);
    this.#last = { row, key };
  }

  add() {
    if (this.#next === undefined) return;
    const row: EnumRow = { name: "", value: `0x${this.#next.toString(16).toUpperCase()}` };
    this.#step({ rows: [...this.rows, row] });
  }

  remove(row: number) {
    this.#step({ rows: this.rows.filter((_, at) => at !== row) });
  }

  #step(next: Partial<EnumDraft>, isMore = false) {
    const open = this.#open;
    if (!open) return;
    if (!isMore) this.#before = [...this.#before, open.draft];
    this.#last = undefined;
    this.#put({ ...open.draft, ...next });
  }

  #put(draft: EnumDraft) {
    if (!this.#open) return;
    const { refusal: _, ...open } = this.#open;
    this.#open = { ...open, draft };
  }

  /** Takes back one step in the form, or closes it. Gives `false` without a form. */
  undo() {
    if (!this.#open) return false;
    const draft = this.#before.at(-1);
    this.#before = this.#before.slice(0, -1);
    this.#last = undefined;
    if (draft) this.#put(draft);
    else this.close();
    return true;
  }

  close() {
    this.#open = undefined;
    this.#before = [];
  }

  /** Sends the form to the text. A wrong one stays, and its box gets the focus. */
  commit() {
    const open = this.#open;
    if (!open) return true;
    const { node, box, draft } = open;
    const { to } = this.#trial;
    if (!to) {
      this.#open = { ...open, isTried: true };
      this.#host.focus(box.field);
      return false;
    }
    const before = this.#before;
    this.close();
    const { from } = draft;
    if (from && isSame(from, to)) return true;
    const edit = { kind: "enum", ...(from && { from }), to } as const;
    this.#host.send({ node, field: box.field }, edit, (ending) => {
      if (ending.how !== "refused") return;
      if (this.#open || !this.#host.shows(node)) {
        this.#host.refuse(ending.reason);
        return;
      }
      this.#open = { ...open, refusal: ending.reason };
      this.#before = before;
      this.#host.focus(box.field);
    });
    return true;
  }

  /** The user goes on elsewhere. A form without a step has nothing for the text, and a wrong one goes. */
  leave() {
    if (this.isTyped && this.#trial.to) this.commit();
    this.close();
  }

  /** The declaration moves with the text, and gets other numbers in a new map. */
  follow(next: (one: Open) => Open | undefined) {
    if (!this.#open) return;
    this.#open = next(this.#open);
    if (!this.#open) this.#before = [];
  }
}
