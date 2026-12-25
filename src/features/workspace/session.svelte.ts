import { Effect, Exit, Scope } from "effect";
import { tick } from "svelte";
import {
  startCompiler,
  startPreview,
  UNREAD,
  type Compiled,
  type Compiler,
  type Declaration,
  type MapEdit,
  type Preview,
  type Span,
} from "#features/compile";
import {
  editableOf,
  open as openDocument,
  type Change,
  type Document,
  type Editable,
  type Source,
  type View,
} from "#features/documents";
import { Arranging } from "#features/arrange";
import { Changes } from "#features/changes";
import { Editing } from "#features/edit";
import { MapState, type MapHost, type Place } from "#features/map";
import type { Caret, Editor } from "#features/source";
import { Cursor, Places } from "#features/selection";
import { remember } from "./tab.ts";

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
  readonly document: Editable;
  readonly #takeOver: Document["takeOver"];
  readonly #scope: Scope.Closeable;
  readonly #compiler: Compiler;
  readonly #cursor: Cursor;
  readonly #preview: Preview;
  readonly editing: Editing;
  readonly arranging: Arranging;
  readonly changes: Changes;

  view: View;
  #compiled = $state.raw(UNREAD);
  selected = $state.raw<Declaration>();
  #chosen = $state.raw<readonly number[]>([]);
  caret = $state.raw<Caret>({ position: 0, line: 1, column: 1 });
  find = $state<HTMLInputElement>();
  #isOpen = $state(false);
  #showsSource = $state(false);
  #showsIssues = $state(false);
  #editor: Editor | undefined;
  #beforeSource: Before | undefined;
  #beforeSearch: Before | undefined;
  #beforeChanges: Before | undefined;
  #pause: ReturnType<typeof setTimeout> | undefined;
  #isPaused = true;

  /** Closes the document with the scope. */
  constructor(document: Document, scope: Scope.Closeable, showSource: boolean) {
    this.#scope = scope;
    this.#takeOver = document.takeOver;
    this.map = new MapState(this);
    this.document = editableOf(document);
    this.view = $state.raw(document.view());
    remember(this.view.id);
    this.#cursor = new Cursor(this.document, () => this.#compiler);
    // The compiler tells at once which edits an edit of the text ends, so the boxes follow it first.
    this.document.subscribe(({ changes }) => this.editing.move(changes));
    const places = new Places(() => this.#compiler);
    this.#compiler = Effect.runSync(
      startCompiler(this.document, (compiled) => this.#receive(compiled)).pipe(
        Scope.provide(this.#scope),
      ),
    );
    this.#preview = Effect.runSync(Scope.provide(startPreview, this.#scope));
    this.editing = new Editing({
      sheet: () => this.sheet,
      selected: () => this.selected,
      addressOf: (node) => this.map.addressOf(node),
      isOpen: () => this.open,
      canEdit: () => this.canEdit,
      declared: (declaration) => this.#compiler.declared(declaration),
      placeOf: (declaration) => places.of(declaration),
      find: (place) => places.find(place),
      change: (edits, settle) => this.#compiler.change(edits, settle),
      changed: Effect.suspend(() => this.#compiler.changed),
      preview: (edits, show) => this.#showPreview(edits, show),
      focus: (box) => void this.map.focusBox(box),
      refuse: (reason) => this.arranging.say(reason, { isWrong: true }),
    });
    this.arranging = new Arranging({
      sheet: () => this.sheet,
      selected: () => this.selected,
      chosen: () => this.#chosen,
      choose: (nodes) => {
        this.#cursor.choose(nodes);
        this.#chosen = this.#cursor.chosen;
      },
      addressOf: (node) => this.map.addressOf(node),
      declared: (declaration) => this.#compiler.declared(declaration),
      change: (edits, settle) => this.#compiler.change(edits, settle),
      select: (node) => this.select({ node, field: -1 }, false),
      show: (node) => this.map.showRegister(node),
      open: (node, field) => {
        this.map.closeProperties();
        return this.map.open(node, field);
      },
      between: (one, other) => this.map.between(one, other),
      askFolder: () => this.#askFolder(),
      editing: this.editing,
    });
    this.changes = new Changes({
      name: () => this.view.name,
      saved: document.base,
      file: document.handle,
      compareWith: (bases) => this.#compiler.compareWith(bases),
      reviewed: () => this.#compiled.reviewed,
      canRevert: () => this.canEdit && this.#compiled.issues.length === 0,
      revert: ({ declaration, edit }, settle) => {
        const at = this.#compiler.declared(declaration);
        if (at) this.#compiler.change([{ ...edit, at }], settle);
        return at !== undefined;
      },
      openRegister: (node) => void this.#openChanged(node),
      leave: () => (this.#beforeChanges = this.#before()),
      comeBack: () => void this.#leaveChanges(),
      scope: this.#scope,
    });
    this.changes.follow();
    this.document.subscribe(({ view, changes }) => {
      if (view.id !== this.view.id) remember(view.id);
      this.view = view;
      this.changes.follow();
      this.takeFree();
      if (changes.length === 0) return;
      this.#update();
      this.#waitForPause();
    });
    this.#showsSource = showSource;
  }

  /** Ends when storage has the last edits, or refused them. */
  readonly close = Effect.suspend(() => {
    clearTimeout(this.#pause);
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
    if (isNew) this.#renew();
    this.changes.choice.update();
    this.#showsIssues = compiled.issues.length > 0 && (this.#showsIssues || this.#isPaused);
    if (isNew && this.#editor) this.#followCaret();
    else this.#update();
    if (isNew && this.open) void this.map.followField();
    this.#editor?.mark(this.problems);
    if (isNew) this.#editor?.hint(this.#hints());
  }

  /** Where the text is unusual. */
  #hints() {
    const spans = this.sheet?.hints.map((hint) => this.#compiler.spanInText(hint)) ?? [];
    return spans.filter((span) => span !== undefined);
  }

  /** The new map can give other numbers to what the user selected and to what a box has. */
  #renew() {
    this.#cursor.renew();
    this.editing.renew();
    this.#chosen = this.#cursor.chosen;
  }

  async #askFolder() {
    this.map.query = "";
    await tick();
    this.find?.focus();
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
    isWriter: this.view.access === "write",
    compiler: this.#compiler,
    document: this.document,
  }));
  readonly progress = $derived(this.#compiled.progress);
  /** Whether the text does not have all edits of the map yet. */
  readonly hasPending = $derived(this.#compiled.hasPending);
  /** Whether the user gave a value that is not in the text, which is all that storage keeps. */
  readonly hasUnsaved = $derived.by(() => this.hasPending || this.editing.hasTyped);
  readonly canUndo = $derived.by(() => this.hasPending || this.view.canUndo);
  readonly sheet = $derived(this.#compiled.sheet);
  readonly comparison = $derived.by(() => this.changes.comparison);
  readonly source = $derived.by(() => {
    if (!this.#showsSource) return "closed";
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
  readonly notice = $derived(this.problem !== undefined || this.progress === "stopped");

  /** The declaration with the start of its first line, which gives the indentation. */
  #spanOf(node: number): Span | undefined {
    const { compiler, document } = this.#live;
    const span = this.sheet && compiler.spanInText(this.sheet.typeSpan(node));
    if (!span) return undefined;
    const line = span.from - document.placeOf(span.from).column + 1;
    const isFirst = document.slice(line, span.from).trim() === "";
    return { from: isFirst ? line : span.from, to: span.to };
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

  get canEdit() {
    return this.view.access === "write";
  }

  /** Takes back the newest of these: the draft, an edit that waits, a step of the text. */
  undo() {
    this.arranging.forget();
    if (!this.editing.cancel() && !this.#compiler.dropLast()) this.document.undo();
  }

  select(declaration: Declaration, open: boolean) {
    if (declaration.node !== this.selected?.node) this.#leaveRegister();
    this.#cursor.select(declaration);
    this.#isOpen = open;
    this.#update();
    const { position } = this.#cursor;
    if (position !== undefined) this.#editor?.moveTo(position);
  }

  #leaveRegister() {
    this.editing.leave();
    this.editing.endDecode();
    this.map.editsFolder = false;
  }

  closeRegister() {
    this.#leaveRegister();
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
    editor?.hint(this.#hints());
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

  async #leaveChanges() {
    const before = this.#beforeChanges;
    this.#beforeChanges = undefined;
    if (before) await this.#restore(before);
  }

  async #openChanged(node: number) {
    this.#beforeChanges = undefined;
    await tick();
    await this.map.goTo({ node, field: -1 });
  }

  /** Another view takes the place of the changes. Gives the place where the user was before them. */
  #hideChanges() {
    if (!this.changes.isOpen) return undefined;
    const before = this.#beforeChanges;
    this.#beforeChanges = undefined;
    this.changes.hide();
    return before;
  }

  #makeRoomForChanges() {
    if (this.changes.isOpen) return;
    this.editing.leave();
    this.arranging.forget();
    this.map.query = "";
    this.#showsSource = false;
  }

  toggleChanges() {
    this.#makeRoomForChanges();
    this.changes.toggle();
  }

  compareWith() {
    this.#makeRoomForChanges();
    this.changes.open("versions");
  }

  /** The strip with the question has its place below the map. */
  async askRegister() {
    this.changes.close();
    await this.hideSource();
    this.arranging.askRegister();
  }

  /** Shows the source at the selected register, or at the marked hit, or at the first in view. */
  async showSource() {
    if (this.#showsSource) return;
    const changed = this.changes.isOpen ? this.changes.node : -1;
    this.#beforeSource = this.#hideChanges() ?? this.#before();
    this.#cursor.keep();
    const target = changed >= 0 ? changed : this.map.target;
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
    return this.#showsSource ? this.hideSource() : this.showSource();
  }

  beginSearch() {
    if (!this.map.searching) this.#beforeSearch = this.#hideChanges() ?? this.#before();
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

export const openSession = Effect.fnUntraced(function* ({ source, pasted, showSource }: Opening) {
  const scope = yield* Scope.make();
  return yield* Effect.gen(function* () {
    const document = yield* openDocument(source);
    if (pasted) yield* document.edit([{ from: 0, to: 0, insert: pasted }]);
    // Without a text there is no map to show.
    return new Session(document, scope, showSource ?? document.text() === "");
  }).pipe(
    Scope.provide(scope),
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
  );
});
