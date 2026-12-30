import { tick, untrack } from "svelte";
import {
  addressParts,
  timesText,
  type Comparison,
  type Declaration,
  type Sheet,
  type FieldEnums,
} from "#features/compile";
import type { Arranging } from "#features/arrange";
import { propertyOf, type Box, type Editing } from "#features/edit";
import { ChangeMarks } from "./change-marks.ts";
import { find, queryOf, type Hits } from "./find.ts";
import { focusControl, isListOpen } from "./cells.ts";
import { frameOf } from "./frame.ts";
import { loadFonts, measureIn, type Family } from "#lib/ui/measure.ts";
import { hexOf } from "#lib/hex.ts";
import { resetValue, valueText } from "./numbers.ts";
import { borderHeightOf, borderWidthOf, observeBox } from "./observe.ts";
import { Sections, type Section } from "./groups.ts";
import { elementsOf, RowList, Rows } from "./rows.ts";
import { balancedName } from "./strip.ts";

const ROWS_ABOVE = 2;
const ROWS_BELOW = 3;
/** The types of TypeScript do not have `focusVisible` yet. */
const MARKED: FocusOptions & { readonly focusVisible: boolean } = {
  preventScroll: true,
  focusVisible: true,
};

export type Step = "next" | "previous" | "first" | "last";

export type Jump =
  | "name"
  | "address"
  | "field"
  | "bits"
  | "bitRange"
  | "software"
  | "hardware"
  | "reset"
  | "enum"
  | "properties"
  | "decode"
  | "addField";

type PanelScope =
  | { readonly kind: "closed" }
  | { readonly kind: "declaration"; readonly node: number }
  | { readonly kind: "register"; readonly node: number }
  | { readonly kind: "field"; readonly node: number };

/** What the map needs from the screen around it. The selection belongs to the map and the source. */
export interface MapHost {
  readonly sheet: Sheet | undefined;
  /** What changed since an older text. */
  readonly comparison: Comparison | undefined;
  readonly selected: Declaration | undefined;
  /** Whether the selected register shows its fields. */
  readonly open: boolean;
  /** Registers with an error in their current text. */
  readonly broken: ReadonlySet<number>;
  /** Whether the source shows, and if it stands beside the map. */
  readonly source: "closed" | "below" | "beside";
  readonly declaration: (node: number) => string;
  readonly select: (declaration: Declaration, open: boolean) => void;
  readonly closeRegister: () => void;
  /** What stands on the end of the map in place of its own strip. */
  readonly strips: readonly unknown[];
  /** The strips below a panel. */
  readonly panelStrips: readonly unknown[];
  /** Whether a panel covers the map. Its own strip comes back after that. */
  readonly hasPanel: boolean;
  /** The values of the open register that the user changes. */
  readonly editing: Editing;
  readonly arranging: Arranging;
  /** Whether the document takes edits. */
  readonly canEdit: boolean;
  readonly enumsOf: (field: Declaration, about?: "enums" | "resets") => FieldEnums | undefined;
  /** Asks what the page needs, such as the enums of the field in `properties`. */
  readonly ask: (about?: "enums" | "resets") => void;
  readonly undo: () => void;
}

/** One element of an array of containers, or several closed ones, with its bytes. */
export interface Container {
  readonly row: number;
  readonly name: string;
  readonly from: bigint;
  readonly to: bigint;
  /** What another compiler does with it. */
  readonly others: readonly string[];
}

export interface Place {
  readonly scrollTop: number;
  /** The distance from the top of the view to the selected register, if there is one. */
  readonly selectedTop: number | undefined;
  readonly query: string;
}

export class MapState {
  readonly host: MapHost;
  #query = $state("");
  #applied = $state("");
  #searchFrame: number | undefined;
  width = $state(0);
  height = $state(0);
  #listBarWidth = $state(0);
  #listNameWidth = $state(0);
  #listViewHeight = $state(0);
  #listViewLayout = "";
  #openBarWidth = $state(0);
  #openNameWidth = $state(0);
  fieldColWidth = $state(0);
  scrollTop = $state(0);
  #scrollBeforeTemporaryList = 0;
  #resetOnMount = false;
  /** The container that has the focus. */
  focused = $state.raw<Container>();
  #fontsLoaded = $state(false);
  /** The place of the marked hit, if an arrow key moved it. */
  #moved = $state.raw<{ readonly hits: object; readonly at: number }>();
  #sections = $derived.by(() => this.host.sheet && new Sections(this.host.sheet));
  #collapsed = $state.raw<ReadonlySet<string>>(new Set());
  focusedGroup = $state(-1);
  #elements = $state.raw<ReadonlyMap<string, number>>(new Map());
  #viewport: HTMLElement | undefined;
  readonly resetMenus: ({ openChoices(at?: "first" | "last"): void } | undefined)[] = [];
  /** How many strips the selected register is kept clear of. */
  #strips = 1;
  /** A press of the mouse gives the focus before its click, and nothing may move between them. */
  isPressed = false;
  /** A long touch chose a register, so the click after it does nothing. */
  isHeld = false;
  isTouch = false;
  /** The heading of the open register shows its folder instead of its name. */
  editsFolder = $state(false);
  /** The value of the open register that has the focus, by the name of its property. */
  #focusedValue = $state.raw<{ readonly field: number; readonly property: string }>();
  /** The button for a new field has the focus, but there is no bit for one. */
  showsCapacity = $state(false);

  constructor(host: MapHost) {
    this.host = host;
  }

  get query() {
    return this.#query;
  }

  set query(value: string) {
    this.#cancelSearch();
    this.#query = value;
    this.#applied = value;
  }

  readonly frame = $derived.by(() =>
    frameOf(this.width, this.height, this.host.source === "beside", this.openNode >= 0),
  );
  /** The frame is a new object for each width, and these are the same ones. */
  readonly #heights = $derived.by(() => this.frame.heights);
  readonly parsed = $derived(queryOf(this.#applied));
  readonly searching = $derived(this.parsed.terms.length > 0);
  readonly hits = $derived.by(() =>
    this.searching && this.host.sheet ? find(this.host.sheet, this.parsed) : undefined,
  );
  /** The register that Enter opens, or -1. */
  readonly target = $derived.by(() => {
    if (!this.hits) return -1;
    const at = this.#moved?.hits === this.hits ? this.#moved.at : this.hits.best;
    return this.hits.nodes[at] ?? -1;
  });
  /** What had the focus before the properties took it. */
  #opener: Element | null = null;
  /** The control of the properties that had the focus last, if nothing else in the map had it since. */
  #panelControl: HTMLElement | undefined;
  #panel = $state.raw<PanelScope>({ kind: "closed" });
  /** The field with its properties open, -1 for the register, or `undefined`. */
  readonly properties = $derived.by(() => {
    const node = this.openNode;
    if (
      node < 0 ||
      this.#panel.kind === "closed" ||
      this.#panel.kind === "declaration" ||
      this.#panel.node !== node
    )
      return undefined;
    if (this.#panel.kind === "register") return -1;
    const count = this.host.sheet?.fieldCount(node) ?? 0;
    if (count === 0) return -1;
    const field = this.host.selected?.field ?? -1;
    return field >= 0 && field < count ? field : undefined;
  });
  /** What moves if the field with the open properties goes away. */
  readonly panelMoves = $derived.by(() => {
    const field = this.properties ?? -1;
    if (field < 0 || !this.host.canEdit) return [];
    const moves = this.host.arranging.movesWithout(field);
    return typeof moves === "object" ? moves.label : [];
  });
  readonly openNode = $derived.by(() => (this.host.open ? (this.host.selected?.node ?? -1) : -1));

  /** Whether the properties show the form for the enum of the field. */
  readonly editsEnum = $derived.by(
    () =>
      this.properties !== undefined &&
      this.properties >= 0 &&
      this.host.editing.enumeration.isFor(this.openNode, this.properties),
  );
  /** What else the value with the focus changes. */
  readonly shared = $derived.by(() => {
    if (!this.#focusedValue || this.openNode < 0) return undefined;
    const { field, property } = this.#focusedValue;
    if (property === "encode" && this.editsEnum) return this.host.editing.enumeration.shared;
    return this.host.sheet?.sharedBy({ node: this.openNode, field }, property);
  });

  /** The values of the other uses that the same change replaces. */
  readonly otherValues = $derived.by(() => {
    const { sheet } = this.host;
    if (!this.#focusedValue || !sheet || this.openNode < 0) return [];
    const { field, property } = this.#focusedValue;
    const others = sheet.otherValues({ node: this.openNode, field }, property);
    return others.map(({ use, count }) => {
      const register = sheet.path(use.node);
      // One register can use the type more than once, and then its name does not tell the field.
      const isLone = others.filter(({ use: { node } }) => node === use.node).length === 1;
      const isOwn = use.node === this.openNode;
      const name = isLone && !isOwn ? register : `${register}.${sheet.nameOf(use)}`;
      return {
        value: valueText(sheet.field(use.node, use.field), property),
        name: count > 1 ? timesText(name, count) : name,
      };
    });
  });

  readonly nameSize = $derived.by(() => {
    if (!this.catalog) return this.frame.nameSize;
    return this.frame.phone ? 15 : 16;
  });
  readonly measureName = $derived.by(() => this.#measure("active", this.nameSize));
  readonly measureOpenName = $derived.by(() => this.#measure("active", this.frame.openSize));
  readonly measureField = $derived.by(() => this.#measure("source", this.frame.fieldSize));
  /** What else moves with a value, beside its box and in the properties. */
  readonly measureOthers = $derived.by(() => this.#measure("label", 13));
  /** The lower strip has other letters. */
  readonly measureFact = $derived.by(() => this.#measure("label", this.frame.phone ? 14 : 15));
  readonly measureLabel = $derived.by(() => this.#measure("label", this.frame.labelSize));

  readonly showsDeclaration = $derived.by(
    () =>
      this.#panel.kind === "declaration" &&
      this.#panel.node === this.openNode &&
      this.host.source === "closed",
  );

  async toggleDeclaration(button: HTMLButtonElement) {
    if (!this.#commitDraft()) return;
    if (this.showsDeclaration) {
      this.#panel = { kind: "closed" };
      button.focus({ preventScroll: true });
    } else {
      this.closeProperties();
      this.#panel = { kind: "declaration", node: this.openNode };
    }
    this.host.editing.refreshPreview();
    await tick();
    this.#viewport?.querySelector("#declaration")?.scrollIntoView({ block: "nearest" });
    // A tall declaration can push its toggle past the top of the viewport.
    button.scrollIntoView({ block: "nearest" });
  }

  readonly declaration = $derived.by(() =>
    this.showsDeclaration ? this.host.declaration(this.openNode).split("\n") : [],
  );

  readonly marks = $derived.by(() => {
    const { sheet, comparison } = this.host;
    return sheet && new ChangeMarks(sheet, comparison);
  });

  readonly #fullList = $derived.by(() => {
    const { sheet } = this.host;
    const sections = this.#sections;
    if (!sheet || !sections) return undefined;
    const openElement = (node: number) => this.openElement(node);
    return new RowList({
      sheet,
      sections,
      collapsed: this.#collapsed,
      heights: this.#heights,
      localRulers: this.localRulers,
      openElement,
      hits: undefined,
    });
  });
  readonly #list = $derived.by(() => {
    const { sheet } = this.host;
    const sections = this.#sections;
    if (!sheet || !sections) return undefined;
    if (!this.hits) return this.#fullList;
    const openElement = (node: number) => this.openElement(node);
    return new RowList({
      sheet,
      sections,
      collapsed: this.#collapsed,
      heights: this.#heights,
      localRulers: this.localRulers,
      openElement,
      hits: this.hits,
    });
  });
  readonly adding = $derived.by(() => {
    const { prompt } = this.host.arranging;
    return prompt?.kind === "add" && this.host.source !== "below" ? prompt : undefined;
  });
  /** Search and insertion use the list even when they start inside a register. */
  readonly detail = $derived.by(
    () =>
      this.openNode >= 0 &&
      Boolean(this.host.sheet?.isRegister(this.openNode)) &&
      !this.searching &&
      !this.adding &&
      this.host.arranging.prompt?.kind !== "folder",
  );
  readonly localRulers = $derived.by(
    () => this.host.source === "closed" && this.host.arranging.prompt?.kind !== "folder",
  );
  readonly catalog = $derived.by(
    () => !this.detail && this.localRulers && Boolean(this.host.sheet?.registers),
  );
  readonly insertAfter = $derived(this.adding?.after);
  readonly atAxis = $derived(this.adding?.axisScroll !== undefined);
  insertHeight = $state(0);
  /** Reserve the plain form until the browser measures it, including any errors or shared uses. */
  readonly #slotHeight = $derived(this.insertHeight || (this.frame.phone ? 135 : 79));
  readonly rows = $derived.by(() => {
    if (!this.#list) return undefined;
    const insert =
      this.insertAfter === undefined || this.atAxis
        ? undefined
        : { after: this.insertAfter, height: this.#slotHeight };
    return new Rows(this.#list, insert);
  });
  readonly selectedRow = $derived.by(() => this.rows?.of(this.host.selected?.node ?? -1) ?? -1);
  /** Numbers, so that a scroll of a few pixels changes nothing. */
  readonly #firstShown = $derived.by(() =>
    Math.max(0, (this.rows?.at(this.scrollTop) ?? 0) - ROWS_ABOVE),
  );
  readonly #endShown = $derived.by(() => {
    if (!this.rows) return 0;
    return Math.min(this.rows.length, this.rows.at(this.scrollTop + this.viewHeight) + ROWS_BELOW);
  });
  readonly range = $derived.by(() => {
    if (!this.rows) return [];
    const [first, end] = [this.#firstShown, this.#endShown];
    const shown = Array.from({ length: end - first }, (_, index) => first + index);
    for (const row of [
      this.selectedRow,
      this.focused?.row ?? -1,
      this.rows.headerOf(this.focusedGroup),
    ]) {
      if (row >= 0 && row < this.rows.length && !shown.includes(row)) shown.push(row);
    }
    // In the order of the list, because an element that moves in the page loses the focus.
    return shown.toSorted((a, b) => a - b);
  });

  /** The short view above the source has no room for commands. */
  readonly canArrange = $derived.by(() => this.host.canEdit && this.host.source !== "below");

  shortcutRegister(node = this.host.selected?.node) {
    if (this.focused || this.focusedGroup >= 0 || node === undefined) return undefined;
    if ((this.rows?.of(node) ?? -1) < 0 || !this.host.sheet?.isRegister(node)) return undefined;
    return node;
  }

  #jumpNode(target: Jump) {
    const { selected, sheet, source, arranging, broken, canEdit } = this.host;
    if (!sheet || source === "below" || this.searching) return undefined;
    if (arranging.isBusy || arranging.isAsking) return undefined;
    const node = this.shortcutRegister(selected?.node ?? this.firstVisibleNode);
    if (node === undefined || broken.has(node)) return undefined;
    if (target === "decode" || target === "properties") return node;
    if (!canEdit) return undefined;
    if (target === "bitRange" && (selected?.field ?? -1) < 0) return undefined;
    if (target === "name" || target === "address" || target === "addField") return node;
    return sheet.fieldCount(node) > 0 ? node : undefined;
  }

  canJump(target: Jump) {
    return this.#jumpNode(target) !== undefined;
  }

  async jump(target: Jump) {
    const node = this.#jumpNode(target);
    if (node === undefined) return;
    const { editing, arranging, selected } = this.host;
    const field = selected?.field ?? -1;
    if (node !== this.openNode) {
      await this.open(node);
      if (field >= 0) this.selectField(node, field);
    }
    if (target === "properties") return this.toggleProperties(true);
    if (target === "decode") return this.toggleDecode();
    if (target === "addField") {
      if (arranging.isFull) focusControl(this.#viewport?.querySelector("[data-key=fields]"));
      else {
        await this.#focus(node);
        arranging.addField(true);
      }
      return;
    }
    if (target === "name" || target === "address") return this.focusBox({ field: -1, key: target });
    if (target === "reset" || target === "enum") {
      if (editing.word !== undefined) editing.endDecode();
    }
    return this.focusBox({
      field: Math.max(0, field),
      key: target === "enum" ? "reset-menu" : target,
    });
  }

  /** The strip names the parts of the selected register, or the bytes of a container. */
  readonly showsStrip = $derived.by(() => {
    const { arranging, strips, source } = this.host;
    const notice = strips.length > 0;
    if (this.host.hasPanel) return false;
    if (arranging.isActive) return arranging.hasStrip;
    if (this.focused && !notice && source === "closed") return true;
    if (notice || this.searching || this.selectedRow < 0) return false;
    return source === "closed" || (source === "beside" && this.openNode >= 0);
  });

  #measure(family: Family, size: number) {
    return this.#fontsLoaded
      ? measureIn(family, size)
      : (text: string) => text.length * size * 0.55;
  }

  /** How many strips cover the end of the page. The one with a command stands on the others. */
  readonly stripCount = $derived.by(() => {
    const { arranging, strips, panelStrips, hasPanel } = this.host;
    if (hasPanel) return panelStrips.length;
    return strips.length + Number(arranging.hasStrip) || Number(this.showsStrip);
  });

  get barWidth() {
    return this.#listBarWidth;
  }

  get nameWidth() {
    return this.#listNameWidth;
  }

  get openBarWidth() {
    return this.#openBarWidth;
  }

  get viewHeight() {
    return this.#listViewHeight;
  }

  get #viewLayoutKey() {
    return `${this.width}:${this.height}:${this.host.source}:${this.catalog}:${this.atAxis}:${this.insertHeight}`;
  }

  observeListName = observeBox((entry) => {
    if (!this.detail) this.#listNameWidth = entry.contentRect.width;
  });

  observeListBar = observeBox((entry) => {
    if (!this.detail) this.#listBarWidth = entry.contentRect.width;
  });

  observeOpenName = observeBox((entry) => {
    if (this.detail) this.#openNameWidth = entry.contentRect.width;
  });

  observeOpenBar = observeBox((entry) => {
    if (this.detail) this.#openBarWidth = entry.contentRect.width;
  });

  observeFieldColumn = observeBox((entry) => {
    if (this.detail) this.fieldColWidth = borderWidthOf(entry);
  });

  /** A strip covers the end of the view while a register has the focus. */
  get usableHeight() {
    if (
      this.host.source === "below" ||
      (this.detail && this.showsStrip && !this.host.arranging.hasStrip)
    )
      return this.viewHeight;
    return this.viewHeight - this.frame.strip * Math.max(1, this.stripCount);
  }

  attach = (viewport: HTMLElement) => {
    this.#viewport = viewport;
    untrack(() => {
      if (!this.detail) viewport.scrollTop = this.scrollTop;
    });
    [this.width, this.height] = [innerWidth, innerHeight];
    if (!this.#fontsLoaded) void loadFonts().then(() => (this.#fontsLoaded = true));
    let detailHeight: number | undefined;
    const stop = observeBox((entry) => {
      if (this.detail) {
        const previous = detailHeight;
        detailHeight = entry.contentRect.height;
        // A direct field jump can grow the strip before the first detail measurement.
        if (previous !== undefined && detailHeight >= previous) return;
        const control = viewport.ownerDocument.activeElement;
        if (!control?.closest("[data-field-row]") || !viewport.contains(control)) return;
        const { top, bottom } = control.getBoundingClientRect();
        const origin = viewport.getBoundingClientRect().top;
        // Leave a field alone if the user already scrolled it out of view.
        if (bottom > origin + detailHeight && (previous === undefined || top < origin + previous))
          control.scrollIntoView({ block: "nearest" });
        return;
      }
      detailHeight = undefined;
      this.#listViewHeight = borderHeightOf(entry);
      this.#listViewLayout = this.#viewLayoutKey;
    })(viewport);
    return () => {
      stop();
      if (this.#viewport === viewport) this.#viewport = undefined;
    };
  };

  attachCanvas = () => {
    untrack(() => {
      if (!this.#viewport || this.detail) return;
      if (this.#listViewHeight === 0 || this.#listViewLayout !== this.#viewLayoutKey) {
        this.#listViewHeight = this.#viewport.clientHeight;
        this.#listViewLayout = this.#viewLayoutKey;
      }
      this.#viewport.scrollTop = this.scrollTop;
      const actual = this.scrollTop <= 0 ? 0 : this.#viewport.scrollTop;
      if (actual !== this.scrollTop) this.scrollTop = actual;
    });
  };

  attachDetail = () => {
    if (this.#resetOnMount) {
      this.#resetOnMount = false;
      return;
    }
    if (this.#viewport) this.#viewport.scrollTop = 0;
  };

  /** Detach focus before swapping views so removing the old subtree skips Blink's focus reflow. */
  #releaseFocus() {
    const viewport = this.#viewport;
    if (!viewport) return;
    const active = viewport.ownerDocument?.activeElement;
    const Element = viewport.ownerDocument?.defaultView?.HTMLElement;
    if (Element && active instanceof Element && viewport.contains(active)) active.blur();
  }

  focusInsertion = (input: HTMLInputElement) => {
    input.focus({ preventScroll: true });
    input.select();
  };

  revealInsertion = () => {
    const { rows } = this;
    if (this.atAxis || !rows) return undefined;
    const top = rows.insertTop;
    const row = rows.of(this.insertAfter ?? -1);
    const anchor = row < 0 ? top : rows.bodyTop(row);
    const rowTop = row < 0 ? top : rows.top(row);
    const height = this.#slotHeight;
    const available = this.viewHeight - this.stripCount * this.frame.strip;
    const phone = this.frame.phone;
    const reveal = () => {
      const viewport = this.#viewport;
      if (!viewport) return;
      const start = viewport.getBoundingClientRect().top;
      const visible = (window.visualViewport?.height ?? innerHeight) - start;
      const limit = phone ? Math.min(visible, innerHeight / 2 - start) : visible;
      const room = Math.max(0, Math.min(available, limit) - height);
      const scroll = viewport.scrollTop;
      const next = Math.max(top - room, scroll > anchor ? rowTop : scroll);
      if (next !== scroll) void this.#scrollTo(next);
    };
    untrack(reveal);
    window.visualViewport?.addEventListener("resize", reveal);
    return () => window.visualViewport?.removeEventListener("resize", reveal);
  };

  /** One more strip covers the end of the view, but the selected register there stays in view. */
  keepAboveStrips = () => {
    const [before, now] = [this.#strips, Math.max(1, this.stripCount)];
    this.#strips = now;
    if (now <= before || this.insertAfter !== undefined) return;
    untrack(() => {
      const node = this.host.selected?.node ?? -1;
      if (this.#isInView(node)) void this.show(node);
    });
  };

  /** The name of an open register, as long as its row allows. */
  openName(node: number) {
    const { register } = this.host.editing;
    const name = (register?.node === node ? register.name : this.host.sheet?.name(node)) ?? "";
    const room = this.#openNameWidth - 8;
    return room > 0 ? balancedName(name, room, this.measureOpenName) : name;
  }

  /** The fields as the form shows them, so a draft shows in the bar too. */
  fieldsOf(node: number) {
    return this.host.editing.fieldsOf(node);
  }

  /** Follows the focus to a value of the open register, or away from all of them. */
  followFocus({ target }: FocusEvent) {
    const isPanel = target instanceof HTMLElement && target.closest("[data-panel]") !== null;
    if (
      target instanceof Element &&
      target.closest("[data-keeps-draft]") &&
      this.host.editing.hasDraft
    )
      return;
    if (this.host.source !== "below") this.#panelControl = isPanel ? target : undefined;
    // A menu takes focus from its trigger. Keep the shared fields in view as the user chooses.
    const element = target instanceof Element ? target : undefined;
    const trigger = element?.closest("[role=menu]")?.getAttribute("aria-labelledby");
    const control = (trigger ? document.getElementById(trigger) : element)?.closest("[data-key]");
    const key = control?.getAttribute("data-key") ?? "";
    const field = Number(
      control?.closest("[data-field-row]")?.getAttribute("data-field-row") ?? -1,
    );
    const property = key === "" ? undefined : propertyOf(key);
    this.#focusedValue = property === undefined ? undefined : { field, property };
  }

  leaveFocus({ relatedTarget }: FocusEvent) {
    if (!(relatedTarget instanceof Node && this.#viewport?.contains(relatedTarget))) {
      this.#focusedValue = undefined;
    }
  }

  /** Ends when the page shows the last change. */
  settled() {
    return tick();
  }

  selectField(node: number, field: number) {
    if (this.host.selected?.node === node && this.host.selected.field === field) return;
    this.host.select({ node, field }, true);
  }

  /** The cursor may have moved while the source or Changes hid the register form. */
  resumeInspection = () => untrack(() => this.followSelection());

  /** The shared cursor can move through the map, the source or a restored selection. */
  followSelection() {
    if (this.#panel.kind === "closed") return;
    if (this.#panel.kind === "declaration") {
      if (this.#panel.node !== this.openNode) this.#panel = { kind: "closed" };
      return;
    }
    const field = this.properties;
    if (field === undefined) {
      this.closeProperties();
      return;
    }
    const { enumeration } = this.host.editing;
    if (enumeration.isFor(this.openNode, field)) this.host.ask();
    else enumeration.leave();
  }

  /** A phone would show its keys for the first box, so the focus goes there only elsewhere. */
  showProperties(of: "register" | "field", fromKeyboard = false) {
    const node = this.openNode;
    if (node < 0) return this.settled();
    this.host.editing.enumeration.leave();
    if (this.properties === undefined && typeof document !== "undefined") {
      this.#opener = document.activeElement;
    }
    const selected = this.host.selected?.field ?? -1;
    this.#showPanel(of === "register" ? -1 : Math.max(0, selected));
    void this.#revealPanel();
    if (this.frame.phone && !fromKeyboard) return this.settled();
    return this.focusBox({ field: this.properties ?? -1, key: "desc" });
  }

  async #revealPanel() {
    await tick();
    this.#viewport?.querySelector("[data-panel]")?.scrollIntoView({ block: "nearest" });
    this.#viewport
      ?.querySelector('[data-map-shortcut="properties"]')
      ?.scrollIntoView({ block: "nearest" });
  }

  #showPanel(field: number) {
    const node = this.openNode;
    if (node < 0) return;
    const count = this.host.sheet?.fieldCount(node) ?? 0;
    if (field < 0 || !count) this.#panel = { kind: "register", node };
    else {
      this.selectField(node, Math.min(field, count - 1));
      this.#panel = { kind: "field", node };
    }
    this.host.ask();
  }

  closeProperties() {
    this.host.editing.enumeration.leave();
    if (this.#panel.kind !== "declaration") this.#panel = { kind: "closed" };
  }

  /** The focus goes back to where it was before the properties. */
  async hideProperties() {
    const opener = this.#opener;
    this.closeProperties();
    await this.settled();
    const isThere =
      typeof HTMLElement !== "undefined" &&
      opener instanceof HTMLElement &&
      opener.isConnected &&
      opener !== document.body;
    if (isThere) focusControl(opener);
    else await this.focusSelected();
  }

  changeProperties(to: "register" | "field" | "closed", fromKeyboard = false) {
    if (!this.#commitDraft()) return this.settled();
    return to === "closed" ? this.hideProperties() : this.showProperties(to, fromKeyboard);
  }

  toggleProperties(fromKeyboard = false) {
    return this.changeProperties(this.properties === undefined ? "field" : "closed", fromKeyboard);
  }

  /** The registers with a row between two others, with those two. */
  between(one: number, other: number) {
    const { rows } = this;
    const ends = [one, other].map((node) => rows?.of(node) ?? -1);
    const [first, last] = [Math.min(...ends), Math.max(...ends)];
    if (!rows || first < 0) return [other];
    const between = Array.from({ length: last - first + 1 }, (_, index) => first + index);
    return between
      .filter((row) => !rows.elements(row) && !rows.isCollapsed(row))
      .map((row) => rows.node(row));
  }

  /** Gives `true` if a click on a register chooses it for a command, and does not open it. */
  takeClick(node: number, { shiftKey, ctrlKey, metaKey }: MouseEvent) {
    const { arranging, canEdit } = this.host;
    if (this.isHeld) {
      this.isHeld = false;
      return true;
    }
    const isMore = ctrlKey || metaKey || arranging.isPicking || arranging.chosen.length > 0;
    if (!canEdit || !(shiftKey || isMore)) return false;
    if (shiftKey) arranging.extendTo(node);
    else arranging.toggle(node);
    return true;
  }

  startInsertion(from: "axis" | "selection") {
    this.flushSearch();
    const after = this.searching ? this.target : this.host.selected?.node;
    const atAxis = from === "axis" || after === undefined || after < 0;
    const overview = this.detail ? undefined : this.#viewport;
    const scroll =
      atAxis && this.host.sheet?.size ? (overview?.scrollTop ?? this.scrollTop) : undefined;
    if (!atAxis) {
      if (this.detail) this.#scrollBeforeTemporaryList = this.scrollTop;
      this.#uncover(after);
    }
    this.host.arranging.askRegister(after, scroll);
  }

  async #returnFromInsertion(after: number, scroll: number | undefined) {
    if (scroll !== undefined) {
      await this.#scrollTo(scroll);
      if (this.detail) {
        await this.focusSelected();
        return;
      }
    } else if ((this.rows?.of(after) ?? -1) >= 0 && this.host.sheet?.isRegister(after)) {
      if (this.detail) this.scrollTop = this.#scrollBeforeTemporaryList;
      await this.focusRegister(after);
      return;
    }
    await tick();
    document.getElementById("add-register")?.focus({ preventScroll: true });
  }

  /** Leaves the question of a command, and gives the focus back to its register. */
  cancelCommand() {
    const { arranging } = this.host;
    if (arranging.isPicking) {
      arranging.cancel();
      document.getElementById("group-registers")?.focus({ preventScroll: true });
      return;
    }
    if (this.adding) {
      const { after, axisScroll } = this.adding;
      arranging.cancel();
      void this.#returnFromInsertion(after, axisScroll);
      return;
    }
    if (arranging.push) {
      this.host.editing.cancel();
      void this.focusBox({ field: -1, key: "address" });
      return;
    }
    const node = arranging.chosen[0];
    arranging.cancel();
    if (this.host.open || node === undefined) void this.focusSelected();
    else void this.focusRegister(node);
  }

  editFolder() {
    return this.focusBox({ field: -1, key: "folder" });
  }

  async toggleDecode() {
    const { editing } = this.host;
    if (!editing.commit()) return;
    const isOver = editing.word !== undefined;
    if (isOver) editing.endDecode();
    else editing.decode(resetValue(editing.register?.fields ?? []));
    await tick();
    const form = document.querySelector(`[data-node="${this.openNode}"]`);
    focusControl(form?.querySelector<HTMLElement>(isOver ? "[data-decode]" : "[data-key=word]"));
  }

  #commitDraft() {
    const { editing } = this.host;
    if (editing.enumeration.isTyped && !editing.enumeration.commit()) return false;
    if (!editing.commit()) {
      if (this.#panelControl?.isConnected && this.#panelControl.matches("[aria-invalid=true]"))
        focusControl(this.#panelControl);
      else if (editing.box) void this.focusBox(editing.box);
      return false;
    }
    return true;
  }

  #finishRegister() {
    if (this.openNode < 0) return true;
    if (!this.#commitDraft()) return false;
    const wasDetail = this.detail;
    this.#panel = { kind: "closed" };
    this.host.closeRegister();
    if (wasDetail) this.#releaseFocus();
    return true;
  }

  beginGroup() {
    const { arranging } = this.host;
    if (arranging.isPicking) {
      this.cancelCommand();
      return;
    }
    if (arranging.chosen.length) {
      arranging.askFolder();
      return;
    }
    const open = this.openNode;
    if (!this.#finishRegister()) return;
    if (open >= 0) {
      arranging.pick(open);
      void this.focusRegister(open);
    } else arranging.beginPicking();
  }

  readonly hasCollapsed = $derived.by(() => {
    const sections = this.#sections;
    return sections && [...this.#collapsed].some((key) => sections.keys.has(key));
  });

  readonly hasExpanded = $derived.by(() => {
    const keys = this.#sections?.keys;
    return keys !== undefined && !keys.isSubsetOf(this.#collapsed);
  });

  async collapseAll() {
    if (
      !this.#sections ||
      this.searching ||
      this.host.arranging.hasQuestion ||
      !this.#finishRegister()
    )
      return;
    this.#collapsed = this.#sections.keys;
    await tick();
    document.getElementById("fold-all")?.focus({ preventScroll: true });
  }

  expandAll() {
    this.#collapsed = new Set();
  }

  toggleGroup(group: Section) {
    this.#setClosed(group, !this.#collapsed.has(group.key));
  }

  #setClosed(section: Section, close: boolean) {
    if (this.host.arranging.hasQuestion) return false;
    const { first, end, key } = section;
    if (close && this.openNode >= first && this.openNode < end && !this.#finishRegister())
      return false;
    const collapsed = new Set(this.#collapsed);
    if (close) collapsed.add(key);
    else collapsed.delete(key);
    this.#collapsed = collapsed;
    return true;
  }

  openElement(node: number) {
    const key = this.#sections?.byNode[node]?.key;
    return key && this.#collapsed.has(key) ? -1 : this.elementOf(node);
  }

  /** Opens or closes an element. The focus goes to its row, or to the run that has it then. */
  async chooseElement(node: number, element: number) {
    const section = this.#sections?.byNode[node];
    if (!section) return;
    const close = this.openElement(node) === element;
    if (!this.#setClosed(section, close)) return;
    if (!close) this.#elements = new Map(this.#elements).set(section.key, element);
    await tick();
    const runs = elementsOf(this.host.sheet?.count(node) ?? 1, this.openElement(node));
    const run = runs.find(({ first, last }) => first <= element && element <= last);
    document.getElementById(`branch-${node}-${run?.first ?? 0}`)?.focus({ preventScroll: true });
  }

  /** The element whose addresses the registers in a container show. A search shows the first ones. */
  elementOf(container: number) {
    const key = this.#sections?.byNode[container]?.key;
    if (this.searching || !key) return 0;
    return Math.min(this.#elements.get(key) ?? 0, (this.host.sheet?.count(container) ?? 1) - 1);
  }

  /** The address of a node inside the open elements around it. */
  addressOf(node: number) {
    return this.host.sheet?.addressIn(node, (container) => this.elementOf(container)) ?? 0n;
  }

  /** The address that `systemrdl-compiler` gives to an element, if that is another one. */
  otherAddressOf(node: number, element = 0) {
    const sheet = this.host.sheet;
    if (!sheet) return undefined;
    let shift = sheet.addressShift(node) + sheet.strideShift(node) * BigInt(element);
    for (let around = sheet.parent(node); around >= 0; around = sheet.parent(around)) {
      shift += sheet.strideShift(around) * BigInt(this.elementOf(around));
    }
    if (shift === 0n) return undefined;
    return this.addressOf(node) + sheet.stride(node) * BigInt(element) + shift;
  }

  /** What `systemrdl-compiler` gives instead of the numbers in the row of some elements. */
  otherNumbersOf(node: number, { first, last }: { readonly first: number; readonly last: number }) {
    const sheet = this.host.sheet;
    if (!sheet) return [];
    const address = this.otherAddressOf(node, first);
    const shift = sheet.strideShift(node);
    const showsStride = sheet.count(node) > 1 && (first === 0 || first < last);
    return [
      ...(address === undefined ? [] : [addressParts(address).join("")]),
      ...(showsStride && shift !== 0n ? [`+= ${hexOf(sheet.stride(node) + shift)}`] : []),
    ];
  }

  /** Opens the containers around a register, so that it has a row. */
  #uncover(node: number) {
    const sheet = this.host.sheet;
    if (!sheet || this.searching || !this.#collapsed.size || this.rows?.of(node) !== -1) return;
    const collapsed = new Set(this.#collapsed);
    for (let at = node; at >= 0; at = sheet.parent(at)) {
      const section = this.#sections?.byNode[at];
      if (section) collapsed.delete(section.key);
    }
    this.#collapsed = collapsed;
  }

  async #scrollTo(top: number) {
    await tick();
    if (this.detail) {
      this.scrollTop = Math.max(0, top);
      return;
    }
    if (!this.#viewport) return;
    this.#viewport.scrollTop = top;
    const next = top <= 0 ? 0 : this.#viewport.scrollTop;
    if (next !== this.scrollTop) {
      this.scrollTop = next;
      await tick();
    }
  }

  page = (event: KeyboardEvent) => {
    if (event.key !== "PageDown" && event.key !== "PageUp") return;
    if (event.defaultPrevented || event.isComposing || !this.#viewport) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const { target } = event;
    if (!(target instanceof HTMLElement) || target.isContentEditable) return;
    if (isListOpen(event) || target.closest("textarea, [role=listbox]")) return;
    if (target instanceof HTMLSelectElement && (target.multiple || target.size > 1)) return;
    const down = event.key === "PageDown";
    for (let el: HTMLElement | null = target; el && el !== this.#viewport; el = el.parentElement) {
      const room = down ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
      if (room > 0 && ["auto", "scroll"].includes(getComputedStyle(el).overflowY)) return;
    }
    event.preventDefault();
    const view = this.#viewport.clientHeight;
    if (!this.detail) {
      this.#listViewHeight = view;
      this.#listViewLayout = this.#viewLayoutKey;
    }
    const height =
      this.host.source === "below" ||
      (this.detail && this.showsStrip && !this.host.arranging.hasStrip)
        ? view
        : view - this.frame.strip * Math.max(1, this.stripCount);
    const page = Math.max(1, Math.floor(height / 2), height - this.frame.heights.register);
    this.#viewport.scrollTop += down ? page : -page;
    if (!this.detail) this.scrollTop = this.#viewport.scrollTop;
  };

  /** Scrolls only if the register is not fully visible. */
  async reveal(node: number) {
    this.#uncover(node);
    await tick();
    await this.#revealRow(this.rows?.of(node) ?? -1);
  }

  #scrollFor(row: number): number | undefined {
    if (!this.rows || row < 0) return undefined;
    const top = this.rows.top(row);
    const bottom = this.rows.bottom(row);
    const height = this.usableHeight;
    if (this.rows.bodyTop(row) < this.scrollTop) return top;
    if (bottom > this.scrollTop + height) return Math.min(top, bottom - height);
    return undefined;
  }

  async #revealRow(row: number) {
    if (this.detail || !this.rows || !this.#viewport || row < 0) return;
    // After a resize or layout-mode change, the observer may not have delivered the new height yet.
    if (this.#listViewHeight === 0 || this.#listViewLayout !== this.#viewLayoutKey) {
      this.#listViewHeight = this.#viewport.clientHeight;
      this.#listViewLayout = this.#viewLayoutKey;
    }
    const next = this.#scrollFor(row);
    if (next !== undefined) await this.#scrollTo(next);
  }

  /** Brings a register into view. The short view above the source has it at the top. */
  show(node: number) {
    return this.host.source === "below" ? this.#anchor(node) : this.reveal(node);
  }

  #isInView(node: number) {
    const row = this.rows?.of(node) ?? -1;
    return (
      this.rows !== undefined &&
      row >= 0 &&
      this.rows.bottom(row) > this.scrollTop &&
      this.rows.bodyTop(row) < this.scrollTop + this.viewHeight
    );
  }

  /** A new size changes the heights of the rows, but a selected register in view stays there. */
  async resize(width: number, height: number) {
    const node = this.host.selected?.node ?? -1;
    const isInView = this.#isInView(node);
    [this.width, this.height] = [width, height];
    if (isInView && this.insertAfter === undefined) await this.show(node);
  }

  /** Puts a register below its folder at the top of the view. */
  async #anchor(node: number) {
    this.#uncover(node);
    await tick();
    const row = this.rows?.of(node) ?? -1;
    if (!this.rows || !this.#viewport || row < 0) return;
    // `viewHeight` is still the one from before the source opened.
    const isSmall =
      this.#viewport.clientHeight < this.frame.heights.register + this.frame.heights.folder;
    const top = this.rows.bodyTop(row);
    await this.#scrollTo(isSmall ? top : top - this.frame.heights.folder);
  }

  async #focus(node: number, field = -1, isMarked = false) {
    await tick();
    if (typeof document === "undefined") return;
    const id = field < 0 ? `register-${node}` : `field-${field}`;
    const control = document.getElementById(id);
    if (control instanceof HTMLInputElement) focusControl(control);
    else {
      // An element that has the focus from a press of the mouse takes no mark.
      if (isMarked) control?.blur();
      control?.focus(isMarked ? MARKED : { preventScroll: true });
    }
  }

  /** A new map can move the register into a folded group or the field to another row. */
  async followField() {
    if (this.openNode >= 0) this.#uncover(this.openNode);
    const field = this.host.selected?.field ?? -1;
    const control = document.activeElement;
    const row = control?.closest("[data-row]");
    const key = control instanceof HTMLElement ? control.dataset.key : undefined;
    if (!row || field < 0 || Number(row.getAttribute("data-row")) === field) return;
    await tick();
    const next = document.querySelector<HTMLElement>(
      `[data-node="${this.openNode}"] [data-row="${field}"] [data-key="${key}"]`,
    );
    const isDraft = this.host.editing.box !== undefined;
    const caret = control instanceof HTMLInputElement ? control.selectionStart : 0;
    this.host.editing.keepDraft(() => focusControl(next));
    if (isDraft && next instanceof HTMLInputElement) next.setSelectionRange(caret, caret);
  }

  editEnum(field: number, isNew: boolean, from: "row" | "panel") {
    if (from === "row") {
      this.#opener = document.querySelector(
        `[data-node="${this.openNode}"] [data-row="${field}"] [data-key=reset-menu]`,
      );
    }
    this.host.editing.enumeration.show(field, isNew);
    return this.focusBox({ field, key: "encode" });
  }

  /** Puts the focus into a value of the open register, or into the form of an enum. */
  async focusBox({
    field,
    key,
  }: Box | { readonly field: number; readonly key: "encode" | "reset-menu" | "bitRange" }) {
    if (key === "folder") this.editsFolder = true;
    if (key === "encode") this.#showPanel(field);
    await tick();
    if (typeof document === "undefined") return;
    const form = document.querySelector(`[data-node="${this.openNode}"]`);
    const place = field < 0 ? "" : `[data-field-row="${field}"] `;
    const control = form?.querySelector<HTMLElement>(`${place}[data-key="${key}"]`);
    const inside =
      control?.querySelector<HTMLElement>("[aria-invalid]") ??
      control?.querySelector<HTMLElement>("[data-last]") ??
      control?.querySelector("input");
    focusControl(inside ?? control);
    if (key === "bitRange") control?.click();
    if (key === "reset-menu") this.resetMenus[field]?.openChoices();
  }

  /** A box returns to the register heading. Escape on the heading button closes the register. */
  async escapeRegister(control?: EventTarget | null) {
    const { arranging, editing } = this.host;
    if (arranging.forget()) return;
    if (arranging.isBusy) {
      arranging.cancel();
      return;
    }
    if (editing.enumeration.close()) {
      const field = this.properties;
      if (field !== undefined && field >= 0) await this.focusBox({ field, key: "encode" });
      return;
    }
    if (editing.cancel()) {
      await tick();
      if (control && control instanceof HTMLInputElement) control.select();
      return;
    }
    if (this.properties !== undefined) {
      if (control && control instanceof Element && control.closest("[data-row]"))
        this.closeProperties();
      else await this.hideProperties();
      return;
    }
    if (this.showsDeclaration) this.#panel = { kind: "closed" };
    else if (editing.word !== undefined) editing.endDecode();
    else if (control === undefined) {
      await this.close();
      return;
    }
    await this.returnToRegister();
  }

  async returnToRegister() {
    const node = this.openNode;
    await this.reveal(node);
    await this.#focus(node);
    this.#viewport
      ?.querySelector("[aria-expanded=true][id^=register-]")
      ?.scrollIntoView({ block: "nearest" });
  }

  #revealField() {
    this.#viewport?.querySelector("[data-row][aria-current]")?.scrollIntoView({ block: "nearest" });
  }

  async stepField(direction: 1 | -1) {
    const count = this.host.sheet?.fieldCount(this.openNode) ?? 0;
    if (!count) return;
    const current = this.host.selected?.field ?? -1;
    const start = direction > 0 ? 0 : count - 1;
    const field = current < 0 ? start : Math.max(0, Math.min(count - 1, current + direction));
    this.selectField(this.openNode, field);
    await tick();
    this.#revealField();
  }

  /** Enter goes from the name to the address, and from there to the fields. */
  async enterHeading(key: string | undefined) {
    const { arranging, editing } = this.host;
    if (key === "address" && arranging.push) {
      document.querySelector<HTMLElement>("[data-push]")?.focus();
      return;
    }
    if (!editing.commit()) return;
    if (key === "name") await this.focusBox({ field: -1, key: "address" });
    else if (key === "address") await this.#focus(this.openNode, 0);
    else await this.focusBox({ field: -1, key: "name" });
  }

  focusSelected() {
    const selected = this.host.selected;
    const field = this.properties ?? -1;
    if (this.editsEnum) return this.focusBox({ field, key: "encode" });
    const previous = this.#panelControl;
    const key = previous?.dataset.key;
    const control = previous?.isConnected
      ? previous
      : key && this.#viewport?.querySelector<HTMLElement>(`[data-panel] [data-key="${key}"]`);
    if (control) focusControl(control);
    else if (selected) return this.#focus(selected.node, this.host.open ? selected.field : -1);
    return Promise.resolve();
  }

  /** Shows where a command put the register, also after a click. */
  async showRegister(node: number) {
    this.host.select({ node, field: -1 }, false);
    await this.reveal(node);
    await this.#focus(node, -1, true);
  }

  async focusRegister(node: number) {
    this.host.select({ node, field: -1 }, this.openNode === node);
    await this.reveal(node);
    await this.#focus(node);
  }

  async open(node: number, field = -1) {
    const wasDetail = this.detail;
    const switched = wasDetail && this.openNode !== node;
    const willDetail =
      node >= 0 &&
      Boolean(this.host.sheet?.isRegister(node)) &&
      this.host.source !== "below" &&
      !this.adding &&
      this.host.arranging.prompt?.kind !== "folder";
    if (!wasDetail && this.#viewport) {
      this.scrollTop = this.#viewport.scrollTop;
      if (willDetail) {
        if (this.scrollTop !== 0) this.#viewport.scrollTop = 0;
        this.#resetOnMount = true;
      }
    } else if (switched && this.#viewport && this.#viewport.scrollTop !== 0) {
      this.#viewport.scrollTop = 0;
    }
    if (!wasDetail && willDetail) {
      this.#releaseFocus();
      this.#openNameWidth = 0;
    }
    this.query = "";
    this.#uncover(node);
    this.host.select({ node, field }, true);
    await tick();
    this.#resetOnMount = false;
    await this.#focus(node, field);
  }

  adjacent(direction: 1 | -1) {
    if (!this.detail || this.host.arranging.isAsking) return undefined;
    return this.rows?.adjacent(this.selectedRow, direction);
  }

  async stepRegister(direction: 1 | -1) {
    const next = this.adjacent(direction);
    if (next === undefined || !this.#commitDraft()) return;
    await this.open(next);
  }

  async goTo({ node, field }: Declaration) {
    const { sheet, source } = this.host;
    if (sheet?.isRegister(node) && source !== "below") await this.open(node, field);
    else await this.show(node);
  }

  async nextBreak() {
    const next = this.marks?.breakAfter(this.host.selected?.node ?? -1);
    if (next) await this.goTo(next);
  }

  async close() {
    const { selected } = this.host;
    if (!this.#finishRegister()) return;
    if (selected) {
      await this.reveal(selected.node);
      await this.#focus(selected.node);
    }
  }

  /** Moves the marked hit, or the focus in the list of registers. */
  step(to: Step) {
    if (this.detail) return Promise.resolve();
    return this.hits ? this.#stepHit(this.hits, to) : this.#stepRow(to);
  }

  async #stepHit(hits: Hits, to: Step) {
    const at = hits.nodes.indexOf(this.target);
    const count = hits.nodes.length;
    const places = { next: at + 1, previous: at - 1, first: 0, last: count - 1 };
    const place = Math.max(0, Math.min(count - 1, places[to]));
    this.#moved = { hits, at: place };
    await this.reveal(hits.nodes[place] ?? -1);
  }

  async #stepRow(to: Step) {
    const { rows } = this;
    if (!rows || rows.length === 0) return;
    const group = rows.headerOf(this.focusedGroup);
    const at = group >= 0 ? group : (this.focused?.row ?? this.selectedRow);
    const bottom = this.scrollTop + this.usableHeight;
    const offscreen =
      at >= 0 &&
      !this.focused &&
      this.openNode < 0 &&
      (rows.bottom(at) <= this.scrollTop || rows.bodyTop(at) >= bottom);
    const starts = { next: at + 1, previous: at - 1, first: 0, last: rows.length - 1 };
    let row = starts[to];
    if ((at < 0 || offscreen) && (to === "next" || to === "previous")) {
      row = offscreen && to === "previous" ? rows.at(bottom - 1) : this.firstVisible();
    } else if (group >= 0 && to === "next" && !rows.isCollapsed(group)) row = group;
    if (row < 0 || row >= rows.length) return;
    const elements = rows.elements(row);
    if (rows.isCollapsed(row)) {
      await this.#revealRow(row);
      document.getElementById(`group-${rows.node(row)}`)?.focus({ preventScroll: true });
    } else if (!elements) await this.focusRegister(rows.node(row));
    else {
      const id = `branch-${rows.node(row)}-${elements.first}`;
      await this.#revealRow(row);
      document.getElementById(id)?.focus({ preventScroll: true });
    }
  }

  /** Where the rows in view end, from the top of the view. */
  readonly rowEnds = $derived.by(() => {
    const { rows, scrollTop, viewHeight } = this;
    if (this.detail || !rows || rows.length === 0) return [];
    const first = rows.at(scrollTop);
    const count = rows.at(scrollTop + viewHeight) - first + 1;
    return Array.from({ length: count }, (_, index) => first + index).flatMap((row) => {
      const folder = rows.bodyTop(row) - rows.top(row);
      const ends = folder > 0 ? [rows.bodyTop(row), rows.bottom(row)] : [rows.bottom(row)];
      return ends.map((end) => end - scrollTop);
    });
  });

  firstVisible() {
    const { rows } = this;
    if (!rows) return 0;
    let row = rows.at(this.scrollTop);
    if (rows.bottom(row) - this.scrollTop < this.frame.heights.register / 2) row += 1;
    while (rows.elements(row)?.open && row < rows.length - 1) row += 1;
    return row;
  }

  /** The register to show in the source if nothing is selected. */
  get firstVisibleNode() {
    return this.rows && this.rows.length > 0 ? this.rows.node(this.firstVisible()) : undefined;
  }

  #topOfSelected() {
    return this.selectedRow < 0 ? undefined : this.rows?.bodyTop(this.selectedRow);
  }

  get place(): Place {
    const { scrollTop, query } = this;
    const top = this.#topOfSelected();
    return { scrollTop, query, selectedTop: top === undefined ? undefined : top - scrollTop };
  }

  /** Edits can move the registers, so the selected one goes back to its place in the view. */
  async restore({ scrollTop, selectedTop, query }: Place) {
    this.query = query;
    if (this.openNode >= 0) this.#uncover(this.openNode);
    await tick();
    const top = this.#topOfSelected();
    const isKept = top !== undefined && selectedTop !== undefined;
    await this.#scrollTo(isKept ? top - selectedTop : scrollTop);
  }

  #cancelSearch() {
    if (this.#searchFrame === undefined) return;
    cancelAnimationFrame(this.#searchFrame);
    this.#searchFrame = undefined;
  }

  /** Applies any queued Find query before an action reads the current hit. */
  flushSearch() {
    if (this.#searchFrame === undefined) return;
    this.#cancelSearch();
    this.#applied = this.#query;
  }

  async #syncSearchScroll(wasDetail = false) {
    if (this.detail) {
      this.scrollTop = this.#scrollBeforeTemporaryList;
      return;
    }
    const row = this.target >= 0 ? (this.rows?.of(this.target) ?? -1) : -1;
    let next: number | undefined;
    if (row >= 0) next = this.#scrollFor(row);
    else if (this.scrollTop !== 0) next = 0;
    if (next !== undefined) {
      this.scrollTop = Math.max(0, next);
      if (!wasDetail) await this.#scrollTo(this.scrollTop);
    }
  }

  async search(query: string) {
    if (this.detail) this.#scrollBeforeTemporaryList = this.scrollTop;
    this.#query = query;
    if (query === "" || typeof requestAnimationFrame !== "function") {
      this.#cancelSearch();
      const wasDetail = this.detail;
      this.#applied = query;
      await this.#syncSearchScroll(wasDetail);
      return;
    }
    if (this.#searchFrame !== undefined) return;
    this.#searchFrame = requestAnimationFrame(() => {
      this.#searchFrame = undefined;
      if (this.#applied === this.#query) return;
      const wasDetail = this.detail;
      this.#applied = this.#query;
      void this.#syncSearchScroll(wasDetail);
    });
  }
}
