import type {
  Declaration,
  Declared,
  MapEdit,
  PropertyValue,
  Settle,
  Sheet,
} from "#features/compile";
import type { Change } from "#features/document";
import { trialOf, type Assignment, type Box, type Register } from "./register.ts";

/** What the boxes need from the file around them. */
export interface EditHost {
  readonly sheet: () => Sheet | undefined;
  readonly selected: () => Declaration | undefined;
  /** The address of a register with the open elements around it. */
  readonly addressOf: (node: number) => bigint;
  readonly declared: (declaration: Declaration) => Declared | undefined;
  readonly change: (edits: readonly MapEdit[], label: string, settle: Settle) => () => boolean;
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

const LABELS = {
  name: "Rename register",
  address: "Move register",
  field: "Rename field",
  bits: "Move bits",
  reset: "Edit reset",
  software: "Edit SW",
  hardware: "Edit HW",
  desc: "Edit description",
} as const;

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
  #sent = $state.raw<readonly Sent[]>([]);
  #changes = $state.raw<readonly Change[]>([]);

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
    return trialOf(sheet, this.#committed, draft.box, draft.text);
  });

  /** What the open register shows, with a valid draft. */
  readonly register = $derived(this.#trial?.register ?? this.#committed);
  readonly box = $derived(this.#draft?.box);
  readonly error = $derived(this.#draft?.refusal ?? this.#trial?.error);
  readonly note = $derived(this.#trial?.note);
  readonly takenAddress = $derived(this.#trial?.takenAddress);
  /** The changes of a draft in the declaration, or none. */
  readonly changes = $derived(
    this.#sent.length > 0 || (this.#draft && !this.error) ? this.#changes : [],
  );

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
    if (this.error !== undefined) this.cancel();
    else this.commit();
  }

  /** An invalid draft stays in its box. */
  commit() {
    const draft = this.#draft;
    if (!draft) return true;
    if (this.error !== undefined) return false;
    const assignment = this.#trial?.assignment;
    this.#draft = undefined;
    if (assignment) this.#send(draft, assignment);
    return true;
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
    this.#host.change([edit], `Edit ${property}`, (refusal) => {
      if (refusal !== undefined) this.#host.refuse(refusal);
    });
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
    const drop = this.#host.change([edit], LABELS[draft.box.key], (refusal) => {
      this.#sent = this.#sent.filter((sent) => sent !== entry);
      this.#changes = [];
      if (refusal !== undefined) this.#refuse(draft, refusal);
      this.#showPreview();
    });
    const entry: Sent = { ...draft, edit, drop };
    this.#sent = [...this.#sent, entry];
  }

  /** The value goes back into its box with the reason, unless the user types in another one. */
  #refuse(draft: Draft, refusal: string) {
    if (this.#draft || draft.node !== this.#node) return;
    this.#draft = { ...draft, refusal };
    this.#host.focus(draft.box);
  }
}
