import { Effect, Exit, Scope } from "effect";
import {
  startCompiler,
  startPreview,
  type Compiled,
  type Compiler,
  type Declaration,
  type MapEdit,
  type Preview,
  type Span,
} from "#features/compile";
import { openDocument, type Change, type Document, type View } from "#features/document";
import { Editing } from "#features/edit";
import { MapState, type MapHost, type Place } from "#features/map";
import type { Caret, Editor } from "#features/source";
import { Cursor } from "#features/selection";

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

export interface OpenFile {
  readonly name: string;
  readonly text: string;
  readonly showSource: boolean;
}

/** Where the user was before a search or the source took the focus. */
interface Before {
  readonly place: Place;
  readonly open: boolean;
  readonly focus: "find" | "map" | "none";
}

function withChange(text: string, { from, to, insert }: Change) {
  return text.slice(0, from) + insert + text.slice(to);
}

/** One open file: its text, its map, and the selection and the errors that both show. */
export class Session implements MapHost {
  readonly map: MapState;
  readonly document: Document;
  readonly #scope = Effect.runSync(Scope.make());
  readonly #compiler: Compiler;
  readonly #cursor: Cursor;
  readonly #preview: Preview;
  readonly editing: Editing;

  view = $state.raw<View>({
    name: "",
    revision: 0,
    edited: false,
    canUndo: false,
    canRedo: false,
    undoLabel: undefined,
  });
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

  constructor({ name, text, showSource }: OpenFile) {
    this.map = new MapState(this);
    this.document = openDocument(name, text);
    this.view = this.document.view();
    this.#compiler = Effect.runSync(
      startCompiler(this.document, (compiled) => this.#receive(compiled)).pipe(
        Scope.provide(this.#scope),
      ),
    );
    this.#cursor = new Cursor(this.document, this.#compiler);
    this.#preview = Effect.runSync(Scope.provide(startPreview, this.#scope));
    this.editing = new Editing({
      sheet: () => this.sheet,
      selected: () => this.selected,
      addressOf: (node) => this.map.addressOf(node),
      declared: (declaration) => this.#compiler.declared(declaration),
      change: (edits, label, settle) => this.#compiler.change(edits, label, settle),
      preview: (edits, show) => this.#showPreview(edits, show),
      focus: (box) => void this.map.focusBox(box),
      refuse: () => undefined,
    });
    this.document.subscribe(({ view }) => {
      this.view = view;
      this.#update();
      this.#waitForPause();
    });
    this.#showsSource = showSource;
  }

  close() {
    clearTimeout(this.#pause);
    Effect.runFork(Scope.close(this.#scope, Exit.void));
  }

  #receive(compiled: Compiled) {
    const isNew = compiled.sheet !== this.#compiled.sheet;
    this.#compiled = compiled;
    this.#showsIssues = compiled.issues.length > 0 && (this.#showsIssues || this.#isPaused);
    if (isNew && this.#editor) this.#followCaret();
    else this.#update();
    this.#editor?.mark(this.problems);
  }

  #waitForPause() {
    clearTimeout(this.#pause);
    this.#isPaused = false;
    this.#pause = setTimeout(() => {
      this.#isPaused = true;
      this.#showsIssues = this.#compiled.issues.length > 0;
      this.#editor?.mark(this.problems);
    }, PAUSE);
  }

  /** Keeps the object if it has the same content, so the map does no work. */
  #update() {
    const { selected } = this.#cursor;
    const isSame =
      selected?.node === this.selected?.node && selected?.field === this.selected?.field;
    if (!isSame) this.selected = selected;
  }

  /** Neither of them is reactive, but both follow each edit, as the view does. */
  readonly #live = $derived.by(() => ({
    name: this.view.name,
    compiler: this.#compiler,
    document: this.document,
  }));
  readonly progress = $derived(this.#compiled.progress);
  readonly sheet = $derived(this.#compiled.sheet);
  readonly source = $derived.by(() => {
    if (!this.#showsSource) return "closed";
    return this.map.width >= SOURCE_BESIDE_MAP ? "beside" : "below";
  });
  /** The short view above the source has no room for a form. */
  readonly open = $derived(this.#isOpen && this.source !== "below");

  readonly #broken = $derived.by(() => {
    const { sheet, issues } = this.#compiled;
    if (!sheet || !this.#showsIssues) return [];
    const { compiler } = this.#live;
    return issues.map((issue) => {
      const found = sheet.declarationAt(compiler.toSheet(compiler.toCurrent(issue.from)));
      return found && sheet.isRegister(found.node) ? found.node : -1;
    });
  });
  readonly broken = $derived(
    new Set(
      this.#broken.flatMap((node) => (node < 0 ? [] : (this.sheet?.instancesOf(node) ?? []))),
    ),
  );
  readonly problems = $derived.by((): readonly Problem[] => {
    const { sheet, issues } = this.#compiled;
    if (!this.#showsIssues) return [];
    const { compiler, document, name } = this.#live;
    return issues.map(({ from, to, message, repair }, index) => {
      const start = compiler.toCurrent(from);
      const node = this.#broken[index] ?? -1;
      return {
        from: start,
        to: compiler.toCurrent(to),
        ...document.placeOf(start),
        message,
        owner: node < 0 || !sheet ? name : sheet.name(node),
        repair: repair && {
          insert: repair.insert,
          run: () => {
            const at = compiler.toCurrent(repair.at);
            document.edit([{ from: at, to: at, insert: repair.insert }]);
          },
        },
      };
    });
  });
  /** The error at the line of the caret, or else the first one. */
  readonly problem = $derived(
    this.problems.find(({ line }) => line === this.caret.line) ?? this.problems[0],
  );
  readonly notice = $derived(this.problem !== undefined || this.progress === "stopped");

  /** The declaration with the start of its first line, which gives the indentation. */
  #spanOf(node: number): Span | undefined {
    const span = this.sheet?.typeSpan(node);
    if (!span) return undefined;
    const { compiler, document } = this.#live;
    const from = compiler.toText(span.from) ?? 0;
    const line = from - document.placeOf(from).column + 1;
    const isFirst = document.slice(line, from).trim() === "";
    return { from: isFirst ? line : from, to: compiler.toText(span.to, -1) ?? from };
  }

  /** The declaration of a register. A draft shows in the one of the open register. */
  declaration(node: number) {
    const span = this.#spanOf(node);
    if (!span) return "";
    const text = this.#live.document.slice(span.from, span.to);
    const changes = node === this.selected?.node ? this.editing.changes : [];
    const lines = changes.reduce(withChange, text).replaceAll("\r", "").split("\n");
    const [, indent = ""] = /^([ \t]*)/u.exec(lines.at(-1) ?? "") ?? [];
    return lines
      .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
      .join("\n")
      .trimStart();
  }

  #showPreview(edits: readonly MapEdit[], show: (changes: readonly Change[]) => void) {
    const span = this.#spanOf(this.selected?.node ?? -1);
    if (!span) return;
    const local = ({ from, to }: Span) => ({ from: from - span.from, to: to - span.from });
    const placed = edits.map((edit) =>
      edit.at
        ? { ...edit, at: { ...edit.at, own: local(edit.at.own), type: local(edit.at.type) } }
        : edit,
    );
    this.#preview({ declaration: this.document.slice(span.from, span.to), edits: placed }, show);
  }

  undo() {
    if (!this.editing.cancel() && !this.editing.dropLast()) this.document.undo();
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
    if (this.selected && this.selected.node !== before) void this.#showSelected();
  }

  #showSelected() {
    const node = this.selected?.node ?? -1;
    return this.source === "below" ? this.map.anchor(node) : this.map.reveal(node);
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
    await this.#showSelected();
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
    return this.#showsSource ? this.hideSource() : this.showSource();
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
