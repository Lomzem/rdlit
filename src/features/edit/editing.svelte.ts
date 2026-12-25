import { Effect } from "effect";
import {
  EditRefused,
  type Declaration,
  type Declared,
  type Field,
  type MapEdit,
  type PropertyValue,
  type Settle,
  type Sheet,
} from "#features/compile";
import type { Change } from "#features/documents";
import {
  decodeTrial,
  partOf,
  propertyOf,
  trialOf,
  type Assignment,
  type Box,
  type Register,
} from "./register.ts";

/** What the boxes need from the file around them. */
export interface EditHost {
  readonly sheet: () => Sheet | undefined;
  readonly selected: () => Declaration | undefined;
  /** The address of a register with the open elements around it. */
  readonly addressOf: (node: number) => bigint;
  /** Whether the document takes edits. */
  readonly canEdit: () => boolean;
  readonly declared: (declaration: Declaration) => Declared | undefined;
  readonly change: (edits: readonly MapEdit[], settle: Settle) => () => boolean;
  /** Ends when the text has all that `change` got until now. */
  readonly changed: Effect.Effect<void, EditRefused>;
  /** Shows what the edits do to the declaration of the selected register. */
  readonly preview: (edits: readonly MapEdit[], show: (changes: readonly Change[]) => void) => void;
  /** Puts the focus into a box and selects its value. */
  readonly focus: (box: Box) => void;
  /** Shows why an edit without a box was refused. */
  readonly refuse: (reason: string) => void;
}

interface Draft {
  readonly node: number;
  readonly box: Box;
  readonly text: string;
  /** Why the library did not take it. */
  readonly refusal?: string;
}

interface Sent extends Draft {
  readonly edit: MapEdit;
  readonly drop: () => boolean;
}

function valueOf(word: string | undefined): PropertyValue | undefined {
  if (word === undefined || word === "true") return word && true;
  return /^\d+$/u.test(word) ? BigInt(word) : { word };
}

function isSame(one: Box, other: Box) {
  return one.key === other.key && one.field === other.field;
}

/**
 * The values that the user changes in the open register. A draft shows its value in the whole form,
 * but the text gets it only after a commit, and only if the library accepts it. Until then the form
 * shows the value that was sent.
 */
export class Editing {
  readonly #host: EditHost;
  #draft = $state.raw<Draft>();
  #isKept = false;
  #sent = $state.raw<readonly Sent[]>([]);
  #changes = $state.raw<readonly Change[]>([]);
  #decoded = $state.raw<{ readonly node: number; readonly word: bigint }>();

  constructor(host: EditHost) {
    this.#host = host;
  }

  readonly #node = $derived.by(() => this.#host.selected()?.node ?? -1);

  /** The register with the values that are on their way to the text. */
  readonly #committed = $derived.by((): Register | undefined => {
    const sheet = this.#host.sheet();
    const node = this.#node;
    if (!sheet || node < 0) return undefined;
    let register: Register = {
      node,
      name: sheet.name(node),
      address: this.#host.addressOf(node),
      fields: sheet.fields(node),
    };
    for (const sent of this.#sent) {
      if (sent.node === node) register = trialOf(sheet, register, sent.box, sent.text).register;
    }
    return register;
  });

  readonly #trial = $derived.by(() => {
    const sheet = this.#host.sheet();
    const draft = this.#draft;
    if (!sheet || !draft || !this.#committed || draft.node !== this.#node) return undefined;
    const { box, text } = draft;
    if (box.key !== "word" && box.key !== "value") {
      return trialOf(sheet, this.#committed, box, text);
    }
    if (this.#decoded?.node !== draft.node) return undefined;
    const { word } = this.#decoded;
    return decodeTrial(this.#committed, { width: sheet.width(draft.node), word }, box, text);
  });

  /** The value that the user decodes with the open register, also while it is only a draft. */
  readonly word = $derived.by(() => {
    if (this.#decoded?.node !== this.#node) return undefined;
    return this.#trial?.word ?? this.#decoded.word;
  });

  /** What the open register shows, with a valid draft. */
  readonly register = $derived(this.#trial?.register ?? this.#committed);
  readonly canEdit = $derived.by(() => this.#host.canEdit());
  readonly box = $derived(this.#draft?.box);
  /** The values of fields that the map does not have yet. */
  readonly #pending = $derived.by(() => {
    const sent = this.#sent.filter(({ node }) => node === this.#node);
    const boxes = [...sent, ...(this.#draft && this.#trial?.assignment ? [this.#draft] : [])];
    return boxes.map(({ box }) => box).filter(({ field }) => field >= 0);
  });
  /** The other fields that get those values too, because they have the same type. */
  readonly #uses = $derived.by(() => {
    const sheet = this.#host.sheet();
    const uses = new Map<number, { readonly field: number; readonly from: Box }[]>();
    if (!sheet) return uses;
    for (const from of this.#pending) {
      const place = { node: this.#node, field: from.field };
      for (const use of sheet.sharedBy(place, propertyOf(from.key) ?? "").uses) {
        if (use.node === this.#node && use.field === from.field) continue;
        const known = uses.get(use.node);
        const entry = { field: use.field, from };
        if (known) known.push(entry);
        else uses.set(use.node, [entry]);
      }
    }
    return uses;
  });
  readonly error = $derived(this.#draft?.refusal ?? this.#trial?.error);
  readonly note = $derived(this.#trial?.note);
  readonly takenAddress = $derived(this.#trial?.takenAddress);
  /** The changes of a draft in the declaration, or none. */
  readonly changes = $derived(
    this.#sent.length > 0 || (this.#draft && !this.error) ? this.#changes : [],
  );

  /** The fields of any register, with the values that they get from the open one. */
  fieldsOf(node: number): readonly Field[] {
    const { register } = this;
    let fields = register?.node === node ? register.fields : this.#host.sheet()?.fields(node);
    for (const { field, from } of this.#uses.get(node) ?? []) {
      const [before, after] = [fields?.[field], register?.fields[from.field]];
      if (before && after) fields = fields?.with(field, { ...before, ...partOf(after, from.key) });
    }
    return fields ?? [];
  }

  /** The text of a box with a draft. */
  textIn(box: Box) {
    return this.#draft && isSame(this.#draft.box, box) ? this.#draft.text : undefined;
  }

  isWrong(box: Box) {
    return this.error !== undefined && this.textIn(box) !== undefined;
  }

  type(box: Box, text: string) {
    if (this.#sent.length === 0 && this.textIn(box) === undefined) this.#changes = [];
    this.#draft = { node: this.#node, box, text };
    this.#showPreview();
  }

  cancel() {
    const isThere = this.#draft !== undefined;
    this.#draft = undefined;
    return isThere;
  }

  /** Drops an invalid draft, or sends a valid one. A click on something else goes on in any case. */
  leave() {
    if (this.#isKept) return;
    if (this.error !== undefined) this.cancel();
    else this.commit();
  }

  /** Moves the focus to another place of the same box, where the draft goes on. */
  keepDraft(move: () => void) {
    this.#isKept = true;
    move();
    this.#isKept = false;
  }

  /** An invalid draft stays in its box. */
  commit() {
    const draft = this.#draft;
    if (!draft) return true;
    if (this.error !== undefined) return false;
    const { assignment, word } = this.#trial ?? {};
    this.#draft = undefined;
    if (word !== undefined) this.decode(word);
    if (assignment) this.#send(draft, assignment);
    return true;
  }

  /**
   * For what needs the whole text, such as a save. It commits the draft and ends when the text has
   * each value that the user gave. If it cannot have one, that value stands in its box with the
   * focus, and the effect fails with the reason. A value to decode is not for the text.
   */
  readonly finish = Effect.suspend(() => {
    const { box } = this;
    const isForText = box !== undefined && box.key !== "word" && box.key !== "value";
    if (!isForText || this.commit()) return this.#host.changed;
    this.#host.focus(box);
    return Effect.fail(new EditRefused({ reason: this.error ?? "" }));
  });

  /** Shows what a value means in the open register. It changes no text, and undo knows nothing of it. */
  decode(word: bigint) {
    this.#decoded = { node: this.#node, word };
  }

  endDecode() {
    this.cancel();
    this.#decoded = undefined;
  }

  /** Sets a value that needs no draft, for example from a list. */
  set(box: Box, text: string) {
    this.type(box, text);
    return this.commit();
  }

  /** Gives a property of a field, or of the register for -1, one of its words, or none. */
  setProperty(field: number, property: string, word: string | undefined) {
    const edit = this.#placed({ kind: "property", property, value: valueOf(word) }, field);
    if (!edit) return;
    this.#host.change([edit], (refusal) => {
      if (refusal !== undefined) this.#host.refuse(refusal);
    });
  }

  /**
   * A new map can give the selected register and its field other numbers. If the text has lost the
   * register, its draft goes too.
   */
  follow(before: Declaration, after: Declaration | undefined) {
    if (!after) {
      if (this.#draft?.node === before.node) this.endDecode();
      return;
    }
    const renumber = <T extends { readonly node: number; readonly box: Box }>(one: T): T => {
      if (one.node !== before.node) return one;
      const field = one.box.field === before.field ? after.field : one.box.field;
      return { ...one, node: after.node, box: { ...one.box, field } };
    };
    if (before.node === after.node && before.field === after.field) return;
    if (this.#draft) this.#draft = renumber(this.#draft);
    this.#sent = this.#sent.map(renumber);
    if (this.#decoded?.node === before.node) this.decode(this.#decoded.word);
  }

  /** Takes back the last value that the text does not have yet. */
  dropLast() {
    const isDropped = this.#sent.at(-1)?.drop() ?? false;
    if (isDropped) this.#sent = this.#sent.slice(0, -1);
    return isDropped;
  }

  #placed(assignment: Assignment, field: number): MapEdit | undefined {
    const at = this.#host.declared({ node: this.#node, field });
    return at && { ...assignment, at };
  }

  #showPreview() {
    const { box } = this;
    const assignment = this.#trial?.assignment;
    const edit = box && assignment && this.#placed(assignment, box.field);
    const edits = [...this.#sent.map((sent) => sent.edit), ...(edit ? [edit] : [])];
    if (edits.length === 0) this.#changes = [];
    else this.#host.preview(edits, (changes) => (this.#changes = changes));
  }

  #send(draft: Draft, assignment: Assignment) {
    const edit = this.#placed(assignment, draft.box.field);
    if (!edit) return;
    const drop = this.#host.change([edit], (refusal) => {
      this.#sent = this.#sent.filter((sent) => sent.drop !== drop);
      this.#changes = [];
      if (refusal !== undefined) this.#refuse(draft, refusal);
      this.#showPreview();
    });
    const entry: Sent = { ...draft, edit, drop };
    this.#sent = [...this.#sent, entry];
  }

  /**
   * The value goes back into its box with the reason. If the user types in another one or left the
   * register, only the reason shows.
   */
  #refuse(draft: Draft, refusal: string) {
    if (this.#draft || draft.node !== this.#node) {
      this.#host.refuse(refusal);
      return;
    }
    this.#draft = { ...draft, refusal };
    this.#host.focus(draft.box);
  }
}
