import { Effect, Exit, Scope } from "effect";
import { tick } from "svelte";
import {
  assignmentsTo,
  startCompiler,
  startPreview,
  UNREAD,
  type Compiled,
  type Compiler,
  type Declaration,
  type FieldEnums,
  type MapEdit,
  type Preview,
  type Question,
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
import { FileWork, keepThumbnail, type Owner } from "#features/files";
import { barsOf, MapState, thumbnailOf, type MapHost, type Place } from "#features/map";
import type { Caret, Editor } from "#features/source";
import { Cursor, Places } from "#features/selection";
import { outdented } from "#lib/outdented.ts";
import { remember } from "./tab.ts";
import { Tools } from "./tools.svelte.ts";

/** An error can last for a moment while the user types, so it shows only after a pause. */
const PAUSE = 950;
const SOURCE_BESIDE_MAP = 1200;
// Each answer can name every field in the map. Keep only a few recently inspected fields.
const RECENT_ENUMS = 4;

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

function withChange(text: string, { from, to, insert }: Change) {
  return text.slice(0, from) + insert + text.slice(to);
}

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
  readonly #preview: Preview;
  readonly editing: Editing;
  readonly arranging: Arranging;
  readonly changes: Changes;

  view: View;
  #compiled = $state.raw(UNREAD);
  #recentEnums: FieldEnums[] = [];
  #waitingForEnums: { field: Declaration; about: "enums" | "resets" } | undefined;
  selected = $state.raw<Declaration>();
  #chosen = $state.raw<readonly number[]>([]);
  caret = $state.raw<Caret>({ position: 0, line: 1, column: 1 });
  find = $state<HTMLInputElement>();
  #isOpen = $state(false);
  #showsSource = $state(false);
  #showsIssues = $state(false);
  #editor: Editor | undefined;
  // A map edit puts the caret at the end of the inserted text, often outside the selected field.
  #userCaret = false;
  #beforeSource: Before | undefined;
  #beforeSearch: Before | undefined;
  #beforeChanges: Before | undefined;
  #pause: ReturnType<typeof setTimeout> | undefined;
  #isPaused = true;

  /** Closes the document with the scope. */
  constructor(
    document: Document,
    scope: Scope.Closeable,
    { pasted, recovers }: Pick<Opening, "pasted" | "recovers">,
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
      showMap: () => this.changes.close(),
    });
    this.flush = document.flush;
    this.view = $state.raw(document.view());
    remember(this.view.id);
    this.#cursor = new Cursor(this.document, () => this.#compiler);
    // The compiler tells at once which edits an edit of the text ends, so the boxes follow it first.
    this.document.subscribe(({ changes }) => this.editing.move(changes));
    const places = new Places(() => this.#compiler);
    this.#compiler = Effect.runSync(
      startCompiler(
        this.document,
        (compiled) => this.#receive(compiled),
        () => this.#question(),
      ).pipe(Scope.provide(this.#scope)),
    );
    this.#preview = Effect.runSync(Scope.provide(startPreview, this.#scope));
    this.editing = new Editing({
      sheet: () => this.sheet,
      selected: () => this.selected,
      elementOf: (container) => this.map.elementOf(container),
      isOpen: () => this.open,
      canEdit: () => this.canEdit,
      declared: (declaration) => this.#compiler.declared(declaration),
      placeOf: (declaration) => places.of(declaration),
      find: (place) => places.find(place),
      enumsOf: this.enumsOf,
      change: (edits, settle) => this.#compiler.change(edits, settle),
      isChanging: () => this.#compiled.hasPending,
      changed: Effect.suspend(() => this.#compiler.changed),
      showsPreview: () => this.map.showsDeclaration,
      preview: (edits, show) => this.#showPreview(edits, show),
      focus: (box) => void this.map.focusBox(box),
      refuse: (reason) => this.arranging.say(reason, { isWrong: true }),
    });
    this.files.settleDraft = () => this.editing.settleDraft();
    this.arranging = this.#makeArranging();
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
    this.#showsSource = pasted === "";
  }

  #makeArranging() {
    return new Arranging({
      sheet: () => this.sheet,
      selected: () => this.selected,
      chosen: () => this.#chosen,
      choose: (nodes) => {
        this.#cursor.choose(nodes);
        this.#chosen = this.#cursor.chosen;
      },
      elementOf: (container) => this.map.elementOf(container),
      declared: (declaration) => this.#compiler.declared(declaration),
      assignmentsTo: (nodes) => assignmentsTo(this.#compiled, nodes),
      ask: () => this.#compiler.ask(),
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

  /** A field selection alone must not put an enum lookup ahead of the next source edit. */
  #question(): Question | undefined {
    const { sheet, arranging, map } = this;
    const { deleting } = arranging;
    if (deleting) return { about: "assignments", places: deleting };
    const field = this.selected;
    if (!sheet || !this.open || !field || field.field < 0) return undefined;
    const pending = this.#waitingForEnums;
    if (!map.editsEnum && pending?.field !== field) return undefined;
    const about = map.editsEnum ? "enums" : pending?.about;
    if (!about || this.enumsOf(field, about)) return undefined;
    return { about, places: [sheet.fieldPlace(field)] };
  }

  readonly enumsOf = (field: Declaration, about: "enums" | "resets" = "enums") => {
    const { sheet, progress } = this.#compiled;
    if (!sheet || progress !== "ready") return undefined;
    return this.#recentEnums.find(
      (answer) => (about === "resets" || answer.hasUses) && answer.isOf(sheet, field),
    );
  };

  readonly ask = (about: "enums" | "resets" = "enums") => {
    const field = this.selected;
    if (
      field &&
      (about === "resets" || (this.map.properties ?? -1) >= 0) &&
      !this.enumsOf(field, about)
    ) {
      this.#waitingForEnums = { field, about };
    }
    this.#compiler.ask();
  };

  #receive(compiled: Compiled) {
    const isNew = compiled.sheet !== this.#compiled.sheet;
    if (isNew) this.#recentEnums = [];
    const { enums } = compiled;
    if (enums && enums !== this.#compiled.enums && enums.sheet === compiled.sheet) {
      this.#recentEnums.unshift(enums);
      if (this.#recentEnums.length > RECENT_ENUMS) this.#recentEnums.pop();
    }
    this.#compiled = compiled;
    if (
      this.#waitingForEnums &&
      this.enumsOf(this.#waitingForEnums.field, this.#waitingForEnums.about)
    )
      this.#waitingForEnums = undefined;
    if (isNew) this.#renew();
    this.changes.choice.update();
    this.#showsIssues = compiled.issues.length > 0 && (this.#showsIssues || this.#isPaused);
    if (isNew && this.#editor && this.#userCaret) this.#followCaret();
    else this.#update();
    if (isNew && this.open) void this.map.followField();
    this.#editor?.mark(this.problems);
    if (isNew) this.#editor?.hint(this.#hints());
    if (isNew && this.#isPaused) this.#keepThumbnail();
    this.arranging.update();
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
    if (isSame) return;
    this.selected = selected;
    if (this.source !== "below") this.map.followSelection();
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
  /** Whether the text does not have all edits of the map yet. */
  readonly hasPending = $derived(this.#compiled.hasPending);
  /** Whether the user gave a value that is not in the text, which is all that storage keeps. */
  readonly hasUnsaved = $derived.by(
    () => this.hasPending || this.arranging.isBusy || this.editing.hasTyped,
  );
  readonly canUndo = $derived.by(
    () => this.hasPending || this.arranging.isBusy || this.view.canUndo,
  );
  readonly sheet = $derived(this.#compiled.sheet);
  readonly comparison = $derived.by(() => this.changes.comparison);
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
   * error of the text waits until the user closes the answer. A command of the map has a strip too,
   * as the changes can have, and then only the newest fact stays.
   */
  readonly strips = $derived.by((): readonly Strip[] => {
    const { fact, answer } = this.files;
    const isAsked = this.arranging.hasStrip || this.changes.hasStrip;
    const showsProblem = this.isBroken && !isAsked && !(fact && answer);
    return [
      ...(fact && !(isAsked && answer) ? (["file"] as const) : []),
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
    const changes = node === this.selected?.node ? this.editing.changes : [];
    const text = this.#live.document.slice(span.from, span.to);
    return outdented(changes.reduce(withChange, text)).trimStart();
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
    if (!this.editing.undo() && !this.arranging.dropPending() && !this.#compiler.dropLast()) {
      this.document.undo();
    }
  }

  /** A draft has no later step, and a step of the text would change what is behind it. */
  redo() {
    if (!this.editing.hasDraft) this.document.redo();
  }

  select(declaration: Declaration, open: boolean) {
    if (this.source !== "below") {
      if (declaration.node !== this.selected?.node) this.#leaveRegister();
      this.#isOpen = open;
    }
    this.#cursor.select(declaration);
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
    this.#userCaret = isUser;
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
    if (this.map.adding) return;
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
    this.tools.endFormat();
    this.editing.leave();
    this.arranging.forget();
    this.map.query = "";
    this.#showsSource = false;
  }

  toggleChanges() {
    // The version on disk stands on the changes.
    if (this.files.comparison) {
      this.files.closeComparison();
      if (this.changes.isOpen) return;
    }
    this.#makeRoomForChanges();
    this.changes.toggle();
  }

  compareWith() {
    if (this.files.comparison) this.files.closeComparison();
    this.#makeRoomForChanges();
    this.changes.open("versions");
  }

  resize(width: number, height: number) {
    if (
      this.source === "beside" &&
      width < SOURCE_BESIDE_MAP &&
      this.map.insertAfter !== undefined
    ) {
      this.#showsSource = false;
      if (this.map.showsDeclaration) this.editing.refreshPreview();
    }
    return this.map.resize(width, height);
  }

  async askRegister() {
    this.tools.endFormat();
    this.files.closeComparison();
    this.changes.close();
    if (this.source === "below") await this.hideSource();
    this.map.startInsertion("axis");
  }

  /** Shows the source at the selected register, or at the marked hit, or at the first in view. */
  async showSource() {
    this.files.closeComparison();
    if (this.#showsSource) return;
    const changed = this.changes.isOpen ? this.changes.node : -1;
    this.#beforeSource = this.#hideChanges() ?? this.#before();
    this.#cursor.keep();
    this.map.flushSearch();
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
    const before = this.#beforeSource;
    if (before) {
      this.#cursor.restore();
      this.#update();
    }
    this.#showsSource = false;
    if (before) await this.#restore(before);
    if (this.map.showsDeclaration) this.editing.refreshPreview();
  }

  toggleSource() {
    return this.source === "closed" ? this.showSource() : this.hideSource();
  }

  get canSwitchPane() {
    if (this.source !== "beside" || this.isCovered || this.arranging.hasQuestion) return false;
    const focus = document.activeElement;
    if (focus?.closest("[aria-label=Source]")) {
      return this.selected !== undefined || this.map.firstVisibleNode !== undefined;
    }
    return Boolean(focus?.closest("#registers")) && !focus?.closest("[data-text]");
  }

  async switchPane() {
    if (!document.activeElement?.closest("[aria-label=Source]")) {
      if (this.editing.commit()) this.#editor?.focus();
      return;
    }
    if (this.selected) {
      await this.map.show(this.selected.node);
      await this.map.focusSelected();
    } else {
      const node = this.map.firstVisibleNode;
      if (node !== undefined) await this.map.focusRegister(node);
    }
  }

  beginSearch() {
    if (!this.map.searching && this.map.query.trim() === "")
      this.#beforeSearch = this.#hideChanges() ?? this.#before();
  }

  async endSearch() {
    const before = this.#beforeSearch;
    this.#beforeSearch = undefined;
    this.find?.blur();
    if (before && (this.map.searching || this.map.query.trim() !== ""))
      await this.#restore({ ...before, focus: "map" });
    else await this.map.focusSelected();
  }

  get hasPanel() {
    return this.tools.formatting !== undefined || this.files.comparison !== undefined;
  }

  /** Whether something stands before the map. */
  get isCovered() {
    return this.tools.isShowingKeys || this.hasPanel;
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
    if (this.arranging.isBusy) return this.map.cancelCommand();
    // They cover the map, and what it asks comes back after them.
    if (this.changes.isOpen) return this.changes.escape();
    if (this.source === "below" && this.arranging.prompt?.kind === "add") return this.hideSource();
    if (this.arranging.isAsking) return this.map.cancelCommand();
    if (this.open && this.editing.hasDraft) return this.map.escapeRegister();
    if (this.source !== "closed") return this.hideSource();
    return this.open ? this.map.escapeRegister() : this.files.dismiss();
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
