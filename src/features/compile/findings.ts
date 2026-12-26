import type { Update } from "#features/documents";
import { Bases, type Base, type Reviewed } from "./bases.ts";
import { Drift } from "./drift.ts";
import type { Declared } from "./edits.ts";
import { FieldEnums } from "./field-enums.ts";
import type { Issue } from "./issues.ts";
import { declarationAt, registersAt } from "./ownership.ts";
import type { BaseReading, EnumReading, Reading } from "./reader.ts";
import { Sheet, type Declaration, type Span } from "./sheet.ts";

/**
 * - `reading`: the map or the errors belong to an older text.
 * - `ready`: they belong to the current text.
 * - `stopped`: the compiler gave up on this text. The next edit or `retry` starts it again.
 */
export type Progress = "reading" | "ready" | "stopped";

export interface Compiled {
  readonly progress: Progress;
  /** The last map without errors, or an incomplete one if the page had none to show. */
  readonly sheet: Sheet | undefined;
  /** The errors of the last text that has an answer. */
  readonly issues: readonly Issue[];
  /** The revision that `issues` belongs to, or -1. */
  readonly revision: number;
  /** Whether the text does not have all edits of the map yet. */
  readonly hasPending: boolean;
  /** What the compiler knows about the older texts of `compareWith`. */
  readonly reviewed: ReadonlyMap<Base, Reviewed>;
  /** The enums of the last field that the page asked for. A new map does not take them away. */
  readonly enums: FieldEnums | undefined;
}

/** Before the first answer. */
export const UNREAD: Compiled = {
  progress: "reading",
  sheet: undefined,
  issues: [],
  revision: -1,
  hasPending: false,
  reviewed: new Map(),
  enums: undefined,
};

function declaredIn(
  sheet: Sheet | undefined,
  drift: Drift,
  { node, field }: Declaration,
): Declared | undefined {
  if (!sheet) return undefined;
  const isField = field >= 0;
  const own = drift.spanInText(isField ? sheet.fieldSpan(node, field) : sheet.span(node));
  const type = drift.spanInText(isField ? sheet.fieldTypeSpan(node, field) : sheet.typeSpan(node));
  const user = drift.spanInText(sheet.span(node));
  if (!own || !type || !user) return undefined;
  const place = { node, field };
  return { own, type, user, name: sheet.nameOf(place), around: sheet.around(place) };
}

/** A text of the document. */
export interface Edition {
  readonly revision: number;
  readonly length: number;
}

/** The Worker looks for enums between the letters of the user only if they wait this long. */
const QUIET = 200;

/** A field of a map whose enums the Worker has to tell. */
interface EnumField {
  readonly sheet: Sheet;
  readonly at: Declaration;
}

/** The answers of the compiler, and the way between their texts and the current one. */
export class Findings {
  readonly bases = new Bases();
  readonly #listener: (compiled: Compiled) => void;
  readonly #sheetDrift: Drift;
  readonly #issueDrift: Drift;
  #compiled: Compiled = UNREAD;
  /** The number of the shown map, if the Worker in use made it. */
  #map: number | undefined;
  #lastMap = 0;
  /** Whether the Worker in use told about a text. Without that it has no map to compare. */
  #hasAnswer = false;
  #hasMap = false;
  /** The last field that the Worker got a question about, also without an answer. */
  #asked: EnumField | undefined;
  #isAsking = false;
  #stopsEnums = false;
  /** Whether the user asked, and does not only go on after a change. */
  #isUrgent = false;

  constructor(length: number, listener: (compiled: Compiled) => void) {
    this.#listener = listener;
    this.#sheetDrift = new Drift(length);
    this.#issueDrift = new Drift(length);
  }

  get compiled() {
    return this.#compiled;
  }

  /** What each request tells the Worker. */
  get known() {
    return { map: this.#map, bases: this.bases.ids };
  }

  /** What the request for the next text tells beside the text. */
  nextMap() {
    this.#lastMap += 1;
    return { ...this.known, number: this.#lastMap, partial: !this.#hasMap };
  }

  /** Whether the page has the answer for the current text, and the Worker in use gave it. */
  get isRead() {
    return this.#hasAnswer && this.#compiled.progress === "ready";
  }

  follow(update: Update) {
    this.#sheetDrift.add(update);
    this.#issueDrift.add(update);
  }

  /** A new Worker has none of the maps. */
  restart() {
    this.#map = undefined;
    this.#hasAnswer = false;
    this.bases.restart();
  }

  #show(next: Partial<Compiled>) {
    this.#compiled = { ...this.#compiled, ...next, reviewed: this.bases.reviewed };
    this.#listener(this.#compiled);
  }

  setProgress(progress: Progress) {
    if (this.#compiled.progress !== progress) this.#show({ progress });
  }

  setPending(hasPending: boolean) {
    if (this.#compiled.hasPending !== hasPending) this.#show({ hasPending });
  }

  /** Shows the answer for the text that the Worker got. */
  receive({ shown, issues }: Reading, { revision, length }: Edition, isCurrent: boolean) {
    this.#hasAnswer = true;
    this.#issueDrift.settle(revision, length);
    const sheet = shown ? new Sheet(shown.columns) : this.#compiled.sheet;
    if (shown && sheet) {
      this.#sheetDrift.settle(revision, length);
      // A blank text has a map too, but that one is no reason to hide a later one.
      this.#hasMap = issues.length === 0 && sheet.size > 0;
      this.#map = shown.map;
      this.bases.compare(shown, sheet);
    }
    this.#show({ progress: isCurrent ? "ready" : "reading", sheet, issues, revision });
  }

  compareWith(bases: readonly Base[]) {
    this.bases.set(bases);
    this.#show({});
  }

  receiveBase(answer: BaseReading) {
    const { sheet } = this.#compiled;
    const map = this.#map;
    this.bases.receive(answer, sheet && map !== undefined ? { map, sheet } : undefined);
    this.#show({});
  }

  /** Tells whether the Worker failed on an older text. */
  failBase() {
    const isBase = this.bases.fail();
    if (isBase) this.#show({});
    return isBase;
  }

  /** The user asks, also after a failure. Tells whether something is missing. */
  wantEnums(at: Declaration | undefined) {
    this.#stopsEnums = false;
    this.#isUrgent = this.missingEnums(at) !== undefined;
    return this.#isUrgent;
  }

  /** The milliseconds before the question about a field, or nothing if the page has its enums. */
  pauseFor(at: Declaration | undefined) {
    if (!this.missingEnums(at)) return undefined;
    return this.#isUrgent ? 0 : QUIET;
  }

  /** The field whose enums the page has not got yet. */
  missingEnums(at: Declaration | undefined): EnumField | undefined {
    const { sheet } = this.#compiled;
    if (!sheet || !at || at.field < 0 || !this.isRead || this.#stopsEnums) return undefined;
    const isKnown =
      this.#asked?.sheet === sheet &&
      this.#asked.at.node === at.node &&
      this.#asked.at.field === at.field;
    return isKnown ? undefined : { sheet, at };
  }

  /** The request about a field. */
  askEnums(field: EnumField) {
    this.#asked = field;
    this.#isUrgent = false;
    this.#isAsking = true;
    return { ...this.known, enumsOf: field.sheet.fieldPlace(field.at) };
  }

  receiveEnums({ enums }: EnumReading) {
    this.#isAsking = false;
    if (!enums || !this.#asked) return;
    const { sheet, at } = this.#asked;
    this.#show({ enums: new FieldEnums(sheet, at, enums) });
  }

  /** Tells whether the Worker failed on the enums of a field, and not on the text. */
  failEnums() {
    const isAsking = this.#isAsking;
    this.#isAsking = false;
    this.#stopsEnums ||= isAsking;
    return isAsking;
  }

  /** The way between the current text and the texts of the shown map and issues. */
  readonly places = {
    spanInText: (span: Span) => this.#sheetDrift.spanInText(span),
    declarationAt: (position: number) => {
      const { sheet } = this.#compiled;
      return sheet && declarationAt(sheet, this.#sheetDrift, position);
    },
    declared: (declaration: Declaration) =>
      declaredIn(this.#compiled.sheet, this.#sheetDrift, declaration),
    registersAt: (error: Span) => {
      const { sheet } = this.#compiled;
      return sheet ? registersAt(sheet, this.#sheetDrift, error) : [];
    },
    toCurrent: (position: number) => this.#issueDrift.toText(position),
  };
}
