import type { Update } from "#features/documents";
import { Bases, type Base, type Reviewed } from "./bases.ts";
import { Drift } from "./drift.ts";
import type { Declared } from "./edits.ts";
import { FieldEnums } from "./field-enums.ts";
import type { Issue } from "./issues.ts";
import { declarationAt, registersAt } from "./ownership.ts";
import type { BaseReading, FactReading, Question, Reading } from "./reader.ts";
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
  /** How many assignments go with some nodes of a map, if they were the last ones that it asked for. */
  readonly assignments:
    | { readonly sheet: Sheet; readonly nodes: readonly number[]; readonly count: number }
    | undefined;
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
  assignments: undefined,
};

/**
 * How many assignments go with some nodes. Nothing while the answer can still come. If it cannot,
 * the page tells of none, and then the Worker refuses to delete any.
 */
export function assignmentsTo(
  { sheet, assignments, progress }: Compiled,
  nodes: readonly number[],
): number | undefined {
  if (progress === "stopped") return 0;
  if (!assignments || assignments.sheet !== sheet) return undefined;
  return isEqual(assignments.nodes, nodes) ? assignments.count : undefined;
}

function isEqual(one: readonly number[], other: readonly number[]) {
  return one.length === other.length && one.every((place, at) => place === other[at]);
}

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

/** The Worker answers questions between the letters of the user only if they wait this long. */
const QUIET = 200;

function sameQuestion(one: Question, other: Question) {
  return one.about === other.about && isEqual(one.places, other.places);
}

/** What the page asks about a map. */
interface Asked {
  readonly sheet: Sheet;
  readonly question: Question;
}

/** Questions that crashed the Worker on a revision; a new map or `want` clears them. */
interface FailedFacts {
  readonly revision: number;
  readonly questions: readonly Question[];
}

/**
 * Where the compiler is with the page's question (enums or assignments):
 * - `ready`: idle; `asked` is the last question sent, `isUrgent` skips the pause.
 * - `asking`: a question is in the Worker; `isUrgent` asks a newer one at once when it returns.
 */
type FactState =
  | { readonly kind: "ready"; readonly asked?: Asked; readonly isUrgent: boolean }
  | { readonly kind: "asking"; readonly asked: Asked; readonly isUrgent: boolean };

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
  #fact: FactState = { kind: "ready", isUrgent: false };
  #failed: FailedFacts | undefined;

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
      if (this.#failed && revision !== this.#failed.revision) this.#failed = undefined;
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

  /** The user asks, also after a failure. Tells whether the Worker can answer now. */
  want(question: Question | undefined) {
    if (!question) return false;
    if (this.#failed) {
      const questions = this.#failed.questions.filter((one) => !sameQuestion(one, question));
      this.#failed = questions.length > 0 ? { ...this.#failed, questions } : undefined;
    }
    const isNeeded = this.missing(question) !== undefined;
    if (isNeeded || !this.isRead) this.#fact = { ...this.#fact, isUrgent: true };
    return isNeeded;
  }

  /** The milliseconds before a question, or nothing if the page has the answer. */
  pauseFor(question: Question | undefined) {
    if (!this.missing(question)) return undefined;
    return this.#fact.isUrgent ? 0 : QUIET;
  }

  /** What to ask the Worker, unless it got this question about the shown map already. */
  missing(question: Question | undefined): Asked | undefined {
    const { sheet } = this.#compiled;
    if (!sheet || !question || !this.isRead) return undefined;
    if (this.#failed?.questions.some((one) => sameQuestion(one, question))) return undefined;
    const { asked } = this.#fact;
    const last = asked?.sheet === sheet ? asked.question : undefined;
    return last && sameQuestion(last, question) ? undefined : { sheet, question };
  }

  /** The request with a question. */
  ask(asked: Asked) {
    this.#fact = { kind: "asking", asked, isUrgent: false };
    return { ...this.known, ...asked.question };
  }

  receiveFact({ fact }: FactReading) {
    if (this.#fact.kind !== "asking") return;
    const { asked, isUrgent } = this.#fact;
    this.#fact = { kind: "ready", asked, isUrgent };
    const { sheet, question } = asked;
    const { about, places } = question;
    if (about === "assignments") {
      const count = fact && "assignments" in fact ? fact.assignments : 0;
      this.#show({ assignments: { sheet, nodes: places, count } });
    } else if (fact && "enums" in fact) {
      const at = sheet.fieldAt(places[0] ?? 0);
      this.#show({ enums: new FieldEnums(sheet, at, fact.enums, about === "enums") });
    }
  }

  /** Tells whether the Worker failed on a question, and not on the text. */
  failFact() {
    if (this.#fact.kind !== "asking") return false;
    const {
      asked: { sheet, question },
      isUrgent,
    } = this.#fact;
    const revision = this.#compiled.revision;
    const prior = this.#failed?.revision === revision ? this.#failed.questions : [];
    const questions = prior.some((one) => sameQuestion(one, question))
      ? prior
      : [...prior, question];
    this.#failed = { revision, questions };
    this.#fact = { kind: "ready", isUrgent };
    if (question.about === "assignments") {
      this.#show({ assignments: { sheet, nodes: question.places, count: 0 } });
    }
    return true;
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
