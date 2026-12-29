import {
  othersIn,
  type Declaration,
  type Ending,
  type FieldEnums,
  type MapEdit,
  type Shared,
  type Sheet,
} from "#features/compile";
import type { Place } from "#features/selection";
import {
  draftOf,
  enumTrial,
  newDraft,
  nextValue,
  type EnumBox,
  type EnumContent,
  type EnumDraft,
  type EnumRow,
} from "./enum-draft.ts";
import { largest } from "./numbers.ts";

type WithoutPlace = Omit<Extract<MapEdit, { kind: "enum" }>, "at">;

/** What the form needs from the values around it. */
export interface EnumHost {
  readonly sheet: () => Sheet | undefined;
  readonly enumsOf: (field: Declaration) => FieldEnums | undefined;
  readonly placeOf: (field: number) => { readonly node: number; readonly place: Place } | undefined;
  readonly send: (at: Declaration, edit: WithoutPlace, settle: (ending: Ending) => void) => void;
  /** Whether the form can come back for this register. */
  readonly shows: (node: number) => boolean;
  readonly focus: (field: number) => void;
  readonly refuse: (reason: string) => void;
}

interface Open {
  readonly draft: EnumDraft;
  /** The draft before the user changed something. */
  readonly first: EnumDraft;
  readonly place: Place;
  readonly node: number;
  /** What the user saw first. The Worker refuses the edit if that is no longer true. */
  readonly enums: FieldEnums | undefined;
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

/** The form with the names and the values of one enum. The text gets all of them together. */
export class EnumForm {
  readonly #host: EnumHost;
  #open = $state.raw<Open>();
  /** The box that had the focus last, so that it can come back to it. */
  at = $state.raw<EnumBox>({ row: -1, key: "name" });

  constructor(host: EnumHost) {
    this.#host = host;
  }

  // Numbers, so that a letter in a box does not look for the other fields again.
  readonly #node = $derived(this.#open?.node ?? -1);
  readonly #field = $derived(this.#open?.box.field ?? -1);
  readonly #from = $derived(this.#open?.draft.from?.name);
  readonly #first = $derived(this.#open?.enums);
  readonly #enums = $derived.by(() => {
    if (this.#node < 0) return undefined;
    return this.#host.enumsOf({ node: this.#node, field: this.#field }) ?? this.#first;
  });
  /** All fields that a change of the enum changes, or the ones that get the new one. */
  readonly shared = $derived.by((): Shared | undefined => {
    const [sheet, from] = [this.#host.sheet(), this.#from];
    if (!sheet || this.#node < 0) return undefined;
    const at = { node: this.#node, field: this.#field };
    if (from === undefined) return sheet.sharedBy(at, "encode");
    return { type: from, uses: this.#enums?.uses ?? [at] };
  });
  /** The map with these fields. It can be the one before the shown one. */
  readonly #shownIn = $derived.by(
    () => (this.#from === undefined ? undefined : this.#enums?.sheet) ?? this.#host.sheet(),
  );
  /** The fields whose reset is a value that the form changes. */
  readonly #resets = $derived.by(() => {
    const { from } = this.#open?.draft ?? {};
    const { to } = this.#trial;
    return from && to ? (this.#enums?.resetsWith(from, to) ?? []) : [];
  });
  /** What the form changes beside the enum. Only a field of the open register needs no other name. */
  readonly also = $derived.by(() => {
    const sheet = this.#shownIn;
    if (!sheet) return [];
    const node = this.#enums?.at.node ?? this.#node;
    const names = new Set<string>();
    for (const field of this.#resets) {
      const name = sheet.nameOf(field);
      names.add(field.node === node ? name : `${sheet.name(field.node)}.${name}`);
    }
    return othersIn([...names]);
  });
  readonly #most = $derived.by(() => {
    const sheet = this.#shownIn;
    return sheet && this.shared ? largest(sheet.leastWidth(this.shared.uses)) : 0n;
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
  readonly isWaiting = $derived(this.#from !== undefined && !this.#enums);
  readonly canAdd = $derived(this.#next !== undefined);
  readonly isTyped = $derived(this.#open !== undefined && this.#open.draft !== this.#open.first);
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
    const enums = this.#host.enumsOf(at);
    this.#open = { draft, first: draft, ...placed, enums, box: { field }, isTried: false };
    this.at = { row: -1, key: "name" };
  }

  type({ row, key }: EnumBox, text: string) {
    const rows = this.rows.map((one, at) => (at === row ? { ...one, [key]: text } : one));
    this.#put(row < 0 ? { name: text } : { rows });
  }

  add() {
    if (this.#next === undefined) return;
    const row: EnumRow = { name: "", value: `0x${this.#next.toString(16).toUpperCase()}` };
    this.#put({ rows: [...this.rows, row] });
  }

  remove(row: number) {
    this.#put({ rows: this.rows.filter((_, at) => at !== row) });
  }

  #put(next: Partial<EnumDraft>) {
    if (!this.#open) return;
    const { refusal: _, ...open } = this.#open;
    this.#open = { ...open, draft: { ...open.draft, ...next } };
  }

  /** Gives `false` without a form. */
  close() {
    const isThere = this.isOpen;
    this.#open = undefined;
    return isThere;
  }

  /** Sends the form to the text. A wrong one stays, and its box gets the focus. */
  commit() {
    const open = this.#open;
    if (!open) return true;
    if (this.isWaiting) return false;
    const { node, box, draft } = open;
    const { to } = this.#trial;
    if (!to) {
      this.#open = { ...open, isTried: true };
      this.#host.focus(box.field);
      return false;
    }
    const sheet = this.#shownIn;
    const pathOf = (one: Declaration) => `${sheet?.path(one.node)}.${sheet?.nameOf(one)}`;
    const told = {
      uses: this.shared?.uses.map(pathOf) ?? [],
      resets: this.#resets.map(pathOf),
    };
    this.close();
    const { from } = draft;
    if (from && isSame(from, to)) return true;
    const edit = { kind: "enum", ...(from && { from }), to, told } as const;
    this.#host.send({ node, field: box.field }, edit, (ending) => {
      if (ending.how !== "refused") return;
      if (this.#open || !this.#host.shows(node)) {
        this.#host.refuse(ending.reason);
        return;
      }
      this.#open = { ...open, refusal: ending.reason };
      this.#host.focus(box.field);
    });
    return true;
  }

  /** The user goes on elsewhere. A form without a change has nothing for the text, and a wrong one goes. */
  leave() {
    if (this.isTyped && this.#trial.to) this.commit();
    this.close();
  }

  /** The declaration moves with the text, and gets other numbers in a new map. */
  follow(next: (one: Open) => Open | undefined) {
    if (this.#open) this.#open = next(this.#open);
  }
}
