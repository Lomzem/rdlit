import { Effect } from "effect";
import {
  type Declaration,
  type Declared,
  type EditRefused,
  type ElementOf,
  type Field,
  type MapEdit,
  type PropertyValue,
  type Settle,
  type Sheet,
} from "#features/compile";
import type { Change } from "#features/documents";
import { movedPlace, type Place } from "#features/selection";
import { EnumForm } from "./enum-form.svelte.ts";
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
  /** The open element of a container. */
  readonly elementOf: ElementOf;
  /** Whether the selected register shows its boxes. */
  readonly isOpen: () => boolean;
  /** Whether the document takes edits. */
  readonly canEdit: () => boolean;
  readonly declared: (declaration: Declaration) => Declared | undefined;
  readonly placeOf: (declaration: Declaration) => Place | undefined;
  readonly find: (place: Place) => Declaration | undefined;
  readonly change: (edits: readonly MapEdit[], settle: Settle) => () => boolean;
  /** Ends when the text has all that `change` got until now. */
  readonly changed: Effect.Effect<void, EditRefused>;
  /** Shows what the edits do to the declaration of the selected register. */
  readonly preview: (edits: readonly MapEdit[], show: (changes: readonly Change[]) => void) => void;
  /** Puts the focus into a box and selects its value, or into the form of an enum. */
  readonly focus: (box: Box | { readonly field: number; readonly key: "encode" }) => void;
  /** Shows why an edit without a box was refused. */
  readonly refuse: (reason: string) => void;
}

/** A value for a declaration. The numbers are the ones of the shown map, and the place outlasts it. */
interface Placed {
  readonly place: Place;
  readonly node: number;
  readonly box: { readonly field: number };
}

interface Draft extends Placed {
  readonly box: Box;
  readonly text: string;
  /** The width of the box. */
  readonly room: number;
  /** Why the library did not take it. */
  readonly refusal?: string;
}

interface Sent extends Draft {
  readonly assignment: Assignment;
  readonly movedFields: readonly number[];
  readonly edit: MapEdit;
}

interface Decoded extends Placed {
  readonly word: bigint;
}

const MARGINS = 14;
const STALE = "Source changed";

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
  #decoded = $state.raw<Decoded>();
  /** The names and the values of the enum of a field. */
  readonly enumeration: EnumForm;

  constructor(host: EditHost) {
    this.#host = host;
    this.enumeration = new EnumForm({
      sheet: host.sheet,
      placeOf: (field) => {
        const node = this.#node;
        const place = host.placeOf({ node, field });
        return place && { node, place };
      },
      send: (declaration, edit, settle) => {
        const at = host.declared(declaration);
        if (at) host.change([{ ...edit, at }], settle);
        else settle({ how: "refused", reason: STALE });
      },
      shows: (node) => node === this.#node && host.isOpen(),
      focus: (field) => host.focus({ field, key: "encode" }),
      refuse: host.refuse,
    });
  }

  readonly #node = $derived.by(() => this.#host.selected()?.node ?? -1);

  /** The register with the values that are on their way to the text. */
  readonly #committed = $derived.by((): Register | undefined => {
    const sheet = this.#host.sheet();
    const node = this.#node;
    const { elementOf } = this.#host;
    if (!sheet || node < 0) return undefined;
    let register: Register = {
      node,
      name: sheet.name(node),
      address: sheet.addressIn(node, elementOf),
      elementOf,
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
    const moved = [...sent, this.#trial].flatMap((one) => one?.movedFields ?? []);
    return [
      ...boxes.map(({ box }) => box).filter(({ field }) => field >= 0),
      ...moved.map((field): Box => ({ field, key: "bits" })),
    ];
  });
  readonly error = $derived(this.#draft?.refusal ?? this.#trial?.error);
  readonly #note = $derived(this.error === undefined ? this.#trial?.note : undefined);
  /** What moves with the draft, once Enter sends it. */
  readonly also = $derived(this.error === undefined ? (this.#trial?.also ?? []) : []);
  /** An address has its note at the box, because the whole number shows how the input was read. */
  readonly addressNote = $derived(this.#draft?.box.key === "address" ? this.#note : undefined);
  /** The value in another notation, and whether it has room in the box. It is smaller than the text. */
  readonly notation = $derived.by(() => {
    const [draft, text] = [this.#draft, this.#note];
    if (!draft || draft.box.key === "address" || text === undefined) return undefined;
    const isInside = draft.text.length * 8 + text.length * 7 + MARGINS < draft.room;
    return { text, isInside };
  });
  /** Whether a box has a value for the text that Enter did not send yet. */
  readonly hasTyped = $derived.by(() => {
    if (this.enumeration.isTyped) return true;
    const key = this.#draft?.box.key;
    if (key === undefined || key === "word" || key === "value") return false;
    return this.error !== undefined || this.#trial?.assignment !== undefined;
  });
  readonly takenAddress = $derived(this.#trial?.takenAddress);
  /** The changes of a draft in the declaration, or none. */
  readonly changes = $derived(
    this.#sent.length > 0 || (this.#draft && !this.error) ? this.#changes : [],
  );

  /** The fields of any register, with the values that they get from the open one. */
  fieldsOf(node: number): readonly Field[] {
    const { register } = this;
    const sheet = this.#host.sheet();
    if (!sheet) return [];
    let fields = register?.node === node ? register.fields : sheet.fields(node);
    for (const { field, key } of this.#pending) {
      const after = register?.fields[field];
      const places = sheet.sharedFields({ node: this.#node, field }, propertyOf(key) ?? "", node);
      for (const place of places) {
        const before = fields[place];
        if (before && after) fields = fields.with(place, { ...before, ...partOf(after, key) });
      }
    }
    return fields;
  }

  /** The text of a box with a draft. */
  textIn(box: Box) {
    return this.#draft && isSame(this.#draft.box, box) ? this.#draft.text : undefined;
  }

  isWrong(box: Box) {
    return this.error !== undefined && this.textIn(box) !== undefined;
  }

  type(box: Box, text: string, room = 0) {
    if (this.#sent.length === 0 && this.textIn(box) === undefined) this.#changes = [];
    const placed = this.#placed(box);
    this.#draft = placed && { ...placed, box, text, room };
    this.#showPreview();
  }

  get hasDraft() {
    return this.#draft !== undefined || this.enumeration.isOpen;
  }

  /** Takes back the newest value that the text does not have. */
  undo() {
    return this.cancel() || this.enumeration.undo();
  }

  cancel() {
    const isThere = this.#draft !== undefined;
    this.#draft = undefined;
    return isThere;
  }

  /**
   * Drops an invalid draft, or sends a valid one. A click on something else goes on in any case. A
   * box that loses the focus leaves only its own draft, because a refused one can come to another.
   * While another tab writes, the value stays in the box, because this tab can take over again.
   */
  leave(left?: Box) {
    if (!left) this.enumeration.leave();
    const box = left ?? this.box;
    if (this.#isKept || !box || this.textIn(box) === undefined) return;
    if (left && !this.canEdit) return;
    if (this.error !== undefined) this.cancel();
    else this.commit();
  }

  /** Moves the focus to another place of the same box, where the draft goes on. */
  keepDraft(move: () => void) {
    this.#isKept = true;
    move();
    this.#isKept = false;
  }

  /** An invalid draft stays in its box. A refused one goes again, because the reason can be gone. */
  commit() {
    const draft = this.#draft;
    if (!draft) return true;
    if (this.#trial?.error !== undefined) return false;
    const { assignment, word, movedFields = [] } = this.#trial ?? {};
    this.#draft = undefined;
    if (word !== undefined) this.decode(word);
    if (assignment) this.#send(draft, assignment, movedFields);
    return true;
  }

  /**
   * For what needs the whole text, such as a save. It commits the draft, and says whether the text
   * has each value that the user gave. A value that the text cannot have stands in its box with the
   * focus. A value to decode is not for the text.
   */
  async settleDraft() {
    const { box } = this;
    const { enumeration } = this;
    if (enumeration.isTyped && !enumeration.commit()) return false;
    const isForText = box !== undefined && box.key !== "word" && box.key !== "value";
    if (isForText && !this.commit()) {
      this.#host.focus(box);
      return false;
    }
    return Effect.runPromise(Effect.isSuccess(this.#host.changed));
  }

  /** Shows what a value means in the open register. It changes no text, and undo knows nothing of it. */
  decode(word: bigint) {
    const placed = this.#placed({ field: -1, key: "word" });
    this.#decoded = placed && { ...placed, word };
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
    const place = { node: this.#node, field };
    const edit = this.#editFor(place, { kind: "property", property, value: valueOf(word) });
    if (!edit) {
      this.#host.refuse(STALE);
      return;
    }
    this.#host.change([edit], (ending) => {
      if (ending.how === "refused") this.#host.refuse(ending.reason);
    });
  }

  /** Each edit of the text moves the values, also before the map follows it. */
  move(changes: readonly Change[]) {
    this.#follow((one) => {
      const place = movedPlace(one.place, changes);
      const isThere = place && (one.box.field < 0 || place.field);
      return isThere ? { ...one, place } : undefined;
    });
  }

  /** A new map can have other numbers for the same places. */
  renew() {
    this.#follow((one) => {
      const found = this.#host.find(one.place);
      const { field } = one.box;
      const next = found && { node: found.node, field: field < 0 ? field : found.field };
      const place = next && this.#host.placeOf(next);
      if (!place || (field >= 0 && next.field < 0)) return undefined;
      return { ...one, place, node: next.node, box: { ...one.box, field: next.field } };
    });
  }

  /** A value whose declaration is gone goes too. */
  #follow(next: <T extends Placed>(one: T) => T | undefined) {
    if (this.#draft) this.#draft = next(this.#draft);
    if (this.#decoded) this.#decoded = next(this.#decoded);
    this.enumeration.follow(next);
    this.#sent = this.#sent.flatMap((sent) => next(sent) ?? []);
  }

  #placed(box: Box): Placed | undefined {
    const node = this.#node;
    const place = this.#host.placeOf({ node, field: box.field });
    return place && { place, node, box };
  }

  #editFor(place: Declaration, assignment: Assignment): MapEdit | undefined {
    const at = this.#host.declared(place);
    return at && { ...assignment, at };
  }

  #showPreview() {
    const { box } = this;
    const assignment = this.#trial?.assignment;
    const values = [
      ...this.#sent,
      ...(box && assignment ? [{ node: this.#node, box, assignment }] : []),
    ];
    const edits = values.flatMap(
      (one) => this.#editFor({ node: one.node, field: one.box.field }, one.assignment) ?? [],
    );
    if (edits.length === 0) this.#changes = [];
    else this.#host.preview(edits, (changes) => (this.#changes = changes));
  }

  #send(draft: Draft, assignment: Assignment, movedFields: readonly number[]) {
    const edit = this.#editFor({ node: draft.node, field: draft.box.field }, assignment);
    if (!edit) {
      this.#host.refuse(STALE);
      return;
    }
    this.#sent = [...this.#sent, { ...draft, assignment, movedFields, edit }];
    this.#host.change([edit], (ending) => {
      const sent = this.#sent.find((one) => one.edit === edit);
      this.#sent = this.#sent.filter((one) => one !== sent);
      this.#changes = [];
      if (ending.how === "refused") this.#refuse(sent, ending.reason);
      this.#showPreview();
    });
  }

  /**
   * The value goes back into its box with the reason. If the box does not show any more, or the user
   * types in another one, only the reason shows.
   */
  #refuse(sent: Sent | undefined, refusal: string) {
    if (!sent || this.#draft || sent.node !== this.#node || !this.#host.isOpen()) {
      this.#host.refuse(refusal);
      return;
    }
    const { place, node, box, text, room } = sent;
    this.#draft = { place, node, box, text, room, refusal };
    this.#host.focus(box);
  }
}
