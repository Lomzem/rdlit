import { Effect, Exit, Scope } from "effect";
import { tick } from "svelte";
import { startCompiler, type Compiled, type Compiler, type Declaration } from "#features/compile";
import {
  editableOf,
  open as openDocument,
  type Document,
  type Editable,
  type Source,
  type View,
} from "#features/documents";
import { FileWork, keepThumbnail, type Owner } from "#features/files";
import { barsOf, MapState, thumbnailOf, type MapHost, type Place } from "#features/map";
import type { Caret, Editor } from "#features/source";
import { Cursor } from "#features/selection";
import { outdented } from "#lib/outdented.ts";
import { remember } from "./tab.ts";
import { Tools } from "./tools.svelte.ts";

/** An error can last for a moment while the user types, so it shows only after a pause. */
const PAUSE = 950;
const SOURCE_BESIDE_MAP = 1200;

export interface Problem {
  readonly from: number;
  readonly to: number;
  readonly line: number;
  readonly column: number;
  readonly message: string;
  /** The register around it, or the file. */
  readonly owner: string;
  readonly repair: { readonly insert: string; readonly run: () => void } | undefined;
}

export interface Opening {
  readonly name: string;
  readonly source: Source;
  /** The first edit of the document. */
  readonly pasted?: string;
  readonly showSource?: boolean;
  /** Whether the user can expect the text of the disk, and not stored edits. */
  readonly recovers?: boolean;
  /** Whether a click opened it, so that the browser can ask for the file. */
  readonly reads?: boolean;
}

/** Where the user was before a search or the source took the focus. */
interface Before {
  readonly place: Place;
  readonly open: boolean;
  readonly focus: "find" | "map" | "none";
}

type Strip = "file" | "problem" | "answer";

/** One open file: its text, its map, and the selection and the errors that both show. */
export class Session implements MapHost {
  readonly map: MapState;
  readonly document: Editable;
  readonly files: FileWork;
  readonly tools: Tools;
  readonly flush: Document["flush"];
  readonly #takeOver: Document["takeOver"];
  readonly #scope: Scope.Closeable;
  readonly #compiler: Compiler;
  readonly #cursor: Cursor;

  view: View;
  #compiled = $state.raw<Compiled>({
    progress: "reading",
    sheet: undefined,
    issues: [],
    revision: -1,
  });
  selected = $state.raw<Declaration>();
  caret = $state.raw<Caret>({ position: 0, line: 1, column: 1 });
  find = $state<HTMLInputElement>();
  #isOpen = $state(false);
  #showsSource = $state(false);
  #showsIssues = $state(false);
  #editor: Editor | undefined;
  #beforeSource: Before | undefined;
  #beforeSearch: Before | undefined;
  #pause: ReturnType<typeof setTimeout> | undefined;
  #isPaused = true;

  /** Closes the document with the scope. */
  constructor(
    document: Document,
    scope: Scope.Closeable,
    { showSource, recovers }: Pick<Opening, "showSource" | "recovers">,
  ) {
    this.#scope = scope;
    this.#takeOver = document.takeOver;
    this.map = new MapState(this);
    this.document = editableOf(document);
    this.files = new FileWork(document, recovers === true);
    this.tools = new Tools({
      document: this.document,
      files: this.files,
      download: document.download,
      registerInText: () => this.#registerInText(),
    });
    this.flush = document.flush;
    this.view = $state.raw(document.view());
    remember(this.view.id);
    this.#compiler = Effect.runSync(
      startCompiler(this.document, (compiled) => this.#receive(compiled)).pipe(
        Scope.provide(this.#scope),
      ),
    );
    this.#cursor = new Cursor(this.document, this.#compiler);
    this.document.subscribe(({ view, changes }) => {
      if (view.id !== this.view.id) remember(view.id);
      this.view = view;
      this.takeFree();
      if (changes.length === 0) return;
      this.#update();
      this.#waitForPause();
    });
    // Without a text there is no map to show.
    this.#showsSource = showSource ?? document.text() === "";
  }

  /** Ends when storage has the last edits, or refused them. */
  readonly close = Effect.suspend(() => {
    clearTimeout(this.#pause);
    this.tools.endFormat();
    return Scope.close(this.#scope, Exit.void);
  });

  /**
   * Writes the document if no tab does. A hidden tab leaves it alone, because the tab that wrote it
   * can be on its way back from a reload.
   */
  takeFree() {
    if (this.view.access !== "free" || globalThis.document.hidden) return;
    Effect.runFork(Effect.ignore(this.#takeOver));
  }

  #receive(compiled: Compiled) {
    const isNew = compiled.sheet !== this.#compiled.sheet;
    this.#compiled = compiled;
    if (isNew) this.#cursor.renew();
    this.#showsIssues = compiled.issues.length > 0 && (this.#showsIssues || this.#isPaused);
    if (isNew && this.#editor) this.#followCaret();
    else this.#update();
    this.#editor?.mark(this.problems);
    if (isNew && this.#isPaused) this.#keepThumbnail();
  }

  #waitForPause() {
    clearTimeout(this.#pause);
    this.#isPaused = false;
    this.#pause = setTimeout(() => {
      this.#isPaused = true;
      this.#showsIssues = this.#compiled.issues.length > 0;
      this.#editor?.mark(this.problems);
      this.#keepThumbnail();
    }, PAUSE);
  }

  /** The list of files shows how the map looks. */
  #keepThumbnail() {
    if (this.sheet) keepThumbnail(this.view.id, thumbnailOf(this.sheet));
  }

  /** Keeps the object if it has the same content, so the map does no work. */
  #update() {
    const { selected } = this.#cursor;
    const isSame =
      selected?.node === this.selected?.node && selected?.field === this.selected?.field;
    if (!isSame) this.selected = selected;
  }

  /** The register and the field at a place, with the bars of the register. */
  ownerAt(position: number): Owner {
    const { sheet } = this;
    const { line } = this.document.placeOf(position);
    const at = this.#compiler.declarationAt(position);
    if (!sheet || !at) return { line, register: undefined, field: undefined, bars: [] };
    const { node, field } = at;
    return {
      line,
      register: sheet.name(node),
      field: field < 0 ? undefined : sheet.field(node, field).name,
      bars: sheet.isRegister(node) ? barsOf(sheet, node, true) : [],
    };
  }

  /** Neither of them is reactive, but both follow each edit, as the view does. */
  readonly #live = $derived.by(() => ({
    name: this.view.name,
    isWriter: this.view.access === "write",
    compiler: this.#compiler,
    document: this.document,
  }));
  readonly progress = $derived(this.#compiled.progress);
  readonly sheet = $derived(this.#compiled.sheet);
  readonly source = $derived.by(() => {
    if (!this.#showsSource || this.files.comparison) return "closed";
    return this.map.width >= SOURCE_BESIDE_MAP ? "beside" : "below";
  });
  /** The short view above the source has no room for a form. */
  readonly open = $derived(this.#isOpen && this.source !== "below");

  /** The registers of each error. */
  readonly #broken = $derived.by(() => {
    if (!this.#showsIssues) return [];
    const { compiler } = this.#live;
    return this.#compiled.issues.map(({ from, to }) =>
      compiler.registersAt({ from: compiler.toCurrent(from), to: compiler.toCurrent(to) }),
    );
  });
  readonly broken = $derived(new Set(this.#broken.flat()));
  readonly problems = $derived.by((): readonly Problem[] => {
    const { sheet, issues } = this.#compiled;
    if (!this.#showsIssues) return [];
    const { compiler, document, name, isWriter } = this.#live;
    return issues.map(({ from, to, message, repair }, index) => {
      const start = compiler.toCurrent(from);
      const node = this.#broken[index]?.[0];
      return {
        from: start,
        to: compiler.toCurrent(to),
        ...document.placeOf(start),
        message,
        owner: node === undefined || !sheet ? name : sheet.name(node),
        repair: isWriter
          ? repair && {
              insert: repair.insert,
              run: () => {
                const at = compiler.toCurrent(repair.at);
                document.edit([{ from: at, to: at, insert: repair.insert }]);
              },
            }
          : undefined,
      };
    });
  });
  /** The error at the line of the caret, or else the first one. */
  readonly problem = $derived(
    this.problems.find(({ line }) => line === this.caret.line) ?? this.problems[0],
  );
  readonly isBroken = $derived(this.problem !== undefined || this.progress === "stopped");
  /**
   * What the strips tell, from the bottom up. A third one would leave no room for the map, so an
   * error of the text waits until the user closes the answer.
   */
  readonly strips = $derived.by((): readonly Strip[] => {
    const { fact, answer } = this.files;
    const showsProblem = this.isBroken && !(fact && answer);
    return [
      ...(fact ? (["file"] as const) : []),
      ...(showsProblem ? (["problem"] as const) : []),
      ...(answer ? (["answer"] as const) : []),
    ];
  });

  /** A panel leaves room only for what came of the last command. */
  readonly panelStrips = $derived(this.strips.filter((strip) => strip === "answer"));

  #registerInText() {
    const { sheet } = this;
    const node = this.selected?.node ?? 0;
    const register = Array.from({ length: (sheet?.size ?? 0) - node }, (_, at) => node + at).find(
      (at) => sheet?.isRegister(at),
    );
    return register === undefined || !sheet
      ? undefined
      : this.#compiler.spanInText(sheet.typeSpan(register));
  }

  declaration(node: number) {
    const { compiler, document } = this.#live;
    const span = this.sheet && compiler.spanInText(this.sheet.typeSpan(node));
    if (!span) return "";
    return outdented(document.slice(span.from, span.to));
  }

  select(declaration: Declaration, open: boolean) {
    this.#cursor.select(declaration);
    this.#isOpen = open;
    this.#update();
    const { position } = this.#cursor;
    if (position !== undefined) this.#editor?.moveTo(position);
  }

  closeRegister() {
    this.#isOpen = false;
  }

  /** Selects what stands at the caret, and moves the map only if that is not in view. */
  #followCaret() {
    const before = this.selected?.node;
    this.#cursor.selectAt(this.caret.position);
    this.#update();
    if (this.selected && this.selected.node !== before) void this.map.show(this.selected.node);
  }

  moveCaret(caret: Caret, isUser: boolean) {
    this.caret = caret;
    if (isUser) this.#followCaret();
  }

  attach(editor: Editor | undefined) {
    this.#editor = editor;
    editor?.focus();
    editor?.mark(this.problems);
  }

  get startPosition() {
    return this.#cursor.position ?? 0;
  }

  #before(): Before {
    const isFind = document.activeElement === this.find;
    const focus = this.selected ? "map" : "none";
    return { place: this.map.place, open: this.#isOpen, focus: isFind ? "find" : focus };
  }

  async #restore({ place, open, focus }: Before) {
    this.#isOpen = open && this.selected !== undefined;
    await this.map.restore(place);
    if (focus === "find") this.find?.focus();
    else if (focus === "map") await this.map.focusSelected();
  }

  /** Shows the source at the selected register, or at the marked hit, or at the first in view. */
  async showSource() {
    this.files.closeComparison();
    if (this.#showsSource) return;
    this.#beforeSource = this.#before();
    this.#cursor.keep();
    const { target } = this.map;
    const node = target >= 0 ? target : (this.selected?.node ?? this.map.firstVisibleNode);
    if (node !== undefined && node !== this.selected?.node) {
      this.#cursor.select({ node, field: -1 });
      this.#update();
    }
    this.map.query = "";
    this.#showsSource = true;
    if (this.selected) await this.map.show(this.selected.node);
  }

  async hideSource() {
    if (!this.#showsSource) return;
    this.#showsSource = false;
    const before = this.#beforeSource;
    if (!before) return;
    this.#cursor.restore();
    this.#update();
    await this.#restore(before);
  }

  toggleSource() {
    return this.source === "closed" ? this.showSource() : this.hideSource();
  }

  beginSearch() {
    if (!this.map.searching) this.#beforeSearch = this.#before();
  }

  async endSearch() {
    const before = this.#beforeSearch;
    this.#beforeSearch = undefined;
    this.find?.blur();
    if (before && this.map.searching) await this.#restore({ ...before, focus: "map" });
    else await this.map.focusSelected();
  }

  /** Whether something stands before the map. */
  get isCovered() {
    return (
      this.tools.isShowingKeys ||
      this.tools.formatting !== undefined ||
      this.files.comparison !== undefined
    );
  }

  /** Runs a command. The list of keys goes away first, so that the user sees what comes of it. */
  async run(command: () => unknown) {
    if (this.tools.isShowingKeys) {
      this.tools.isShowingKeys = false;
      await tick();
    }
    await command();
  }

  /** Closes one thing, the last one that opened first. */
  goBack() {
    if (this.tools.close()) return undefined;
    if (this.files.comparison) return this.files.closeComparison();
    if (this.source !== "closed") return this.hideSource();
    return this.open ? this.map.close() : this.files.dismiss();
  }

  /** Goes to the next error after the caret, and from the last one to the first. */
  async showNextProblem() {
    const { problems } = this;
    const at = this.#editor ? this.caret.position : -1;
    const next = problems.find(({ from }) => from > at) ?? problems[0];
    if (!next) return;
    await this.showSource();
    this.#editor?.moveTo(next.from);
    this.#editor?.focus();
    this.#followCaret();
  }

  repair() {
    this.problem?.repair?.run();
  }

  retry() {
    this.#compiler.retry();
  }
}

export const openSession = Effect.fnUntraced(function* (opening: Opening) {
  const { source, pasted } = opening;
  const scope = yield* Scope.make();
  return yield* Effect.gen(function* () {
    const document = yield* openDocument(source);
    if (pasted) yield* document.edit([{ from: 0, to: 0, insert: pasted }]);
    const session = new Session(document, scope, opening);
    if (opening.reads) session.files.read();
    return session;
  }).pipe(
    Scope.provide(scope),
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
  );
});
