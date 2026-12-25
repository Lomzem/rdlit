import {
  sharedText,
  type Declaration,
  type Declared,
  type MapEdit,
  type Settle,
  type Sheet,
} from "#features/compile";
import { addressText, parseNumber, type Editing } from "#features/edit";
import {
  destinationsOf,
  freeAddress,
  freeBit,
  membersOf,
  parseRegister,
  planMove,
  stepText,
  type Plan,
} from "./plan.ts";

/** What the commands need from the file and the map around them. */
export interface ArrangeHost {
  readonly sheet: () => Sheet | undefined;
  readonly selected: () => Declaration | undefined;
  /** The registers that the user chose, in the order of the text. */
  readonly chosen: () => readonly number[];
  readonly choose: (nodes: readonly number[]) => void;
  /** The address of a register with the open elements around it. */
  readonly addressOf: (node: number) => bigint;
  readonly declared: (declaration: Declaration) => Declared | undefined;
  readonly change: (edits: readonly MapEdit[], settle: Settle) => () => boolean;
  /** Selects a register without a move of the map. */
  readonly select: (node: number) => void;
  /** Brings a register into view and gives it the focus. */
  readonly show: (node: number) => Promise<void>;
  /** Opens a register at a field, or at its bar for -1. */
  readonly open: (node: number, field: number) => Promise<void>;
  /** The registers between two others in the order of the map. */
  readonly between: (one: number, other: number) => readonly number[];
  /** Gives the focus to the search, which finds folders then. */
  readonly askFolder: () => void;
  readonly editing: Editing;
}

/** What the lower strip asks. Without one of these it shows the chosen registers, if there are any. */
export type Prompt =
  | {
      readonly kind: "add";
      readonly after: number;
      readonly name: string;
      readonly address: string;
    }
  | { readonly kind: "move"; readonly address: string }
  | { readonly kind: "folder"; readonly query: string }
  | { readonly kind: "delete" }
  | {
      readonly kind: "drag";
      readonly from: string;
      readonly isFolder: boolean;
      readonly to?: string;
    }
  /** A result or a refusal. The next key or click removes it. */
  | {
      readonly kind: "said";
      readonly text: string;
      readonly isWrong: boolean;
      readonly canUndo: boolean;
    };

function plural(count: number) {
  return `${count} register${count === 1 ? "" : "s"}`;
}

function isInside(folder: string, around: string) {
  return folder === around || folder.startsWith(`${around} / `);
}

/** The commands that add, move and delete registers and fields, and what they ask. */
export class Arranging {
  readonly #host: ArrangeHost;
  #prompt = $state.raw<Prompt>();
  /** What the library has against the last try, until the next one. */
  #refusal = $state<string>();
  /** The library prepares an edit now, so a second Enter does nothing. */
  isBusy = $state(false);
  /** Whether the user chose the registers, so that they stay chosen after Cancel. */
  #isPicked = false;
  /** Where a range starts. */
  #anchor = -1;

  constructor(host: ArrangeHost) {
    this.#host = host;
  }

  readonly prompt = $derived(this.#prompt);
  /** Whether the strip waits for an answer. */
  readonly isAsking = $derived.by(
    () =>
      this.chosen.length > 0 ||
      this.push !== undefined ||
      (this.#prompt !== undefined && this.#prompt.kind !== "said"),
  );
  readonly chosen = $derived.by(() => this.#host.chosen());

  /** The chosen register with the lowest address, which the others follow. */
  readonly first = $derived.by(() => {
    const sheet = this.#host.sheet();
    if (!sheet) return -1;
    return this.chosen.reduce(
      (low, node) => (low < 0 || sheet.address(node) < sheet.address(low) ? node : low),
      -1,
    );
  });

  readonly #plan = $derived.by((): Plan | string | undefined => {
    const sheet = this.#host.sheet();
    if (!sheet || this.#prompt?.kind !== "move" || this.first < 0) return undefined;
    const parsed = parseNumber(this.#prompt.address, "hex");
    if ("error" in parsed) return parsed.error;
    return planMove(sheet, this.chosen, parsed.value - this.#host.addressOf(this.first));
  });
  readonly #newRegister = $derived.by(() => {
    const sheet = this.#host.sheet();
    if (!sheet || this.#prompt?.kind !== "add") return undefined;
    const { after, name, address } = this.#prompt;
    return parseRegister(sheet, after, { name, address });
  });

  /** The registers that leave their place for a move, with the text of the button. */
  readonly pushText = $derived.by(() => {
    const plan = this.#plan;
    return typeof plan === "object" ? this.#pushText(plan) : undefined;
  });
  /** What is wrong with the question in the strip. */
  readonly error = $derived.by(() => {
    if (this.#refusal !== undefined) return this.#refusal;
    return typeof this.#plan === "string" ? this.#plan : undefined;
  });
  readonly owner = $derived.by(() => {
    const plan = this.#plan;
    const sheet = this.#host.sheet();
    if (typeof plan !== "object" || !plan.pushed || !sheet) return undefined;
    return `In use by ${sheet.name(plan.pushed.node)}`;
  });
  /** The box with the error of a new register. It shows only after a try. */
  #isTried = $state(false);
  readonly wrong = $derived.by(() => {
    const register = this.#newRegister;
    return this.#isTried && register && "wrong" in register ? register : undefined;
  });

  /** What else a command changes, because the text of a chosen register makes several of them. */
  readonly shared = $derived.by(() => {
    const sheet = this.#host.sheet();
    const all = this.chosen.map((node) => sheet?.sharedBy({ node, field: -1 }, "name"));
    return sharedText(all.find((one) => (one?.uses.length ?? 0) > 1));
  });

  /** What an address in the open register would push, if it is in use. */
  readonly push = $derived.by(() => {
    const { editing, sheet, selected, addressOf } = this.#host;
    const node = selected()?.node ?? -1;
    const map = sheet();
    if (!map || node < 0 || editing.takenAddress === undefined) return undefined;
    const plan = planMove(map, [node], editing.takenAddress - addressOf(node));
    if (typeof plan === "string" || !plan.pushed) return undefined;
    const { from, to, node: first } = plan.pushed;
    const shift = addressOf(first) - from;
    return {
      name: map.name(first),
      from: addressText(from + shift).slice(-4),
      to: addressText(to + shift).slice(-4),
      text: this.#pushText(plan),
      plan,
    };
  });

  /** Whether the strip has something to show. */
  readonly isActive = $derived(
    this.#prompt !== undefined || this.chosen.length > 0 || this.push !== undefined,
  );

  readonly #isMoving = $derived(this.#prompt?.kind === "folder");
  readonly #folders = $derived.by(() => {
    const sheet = this.#host.sheet();
    return sheet && this.#isMoving ? destinationsOf(sheet, this.chosen) : [];
  });
  readonly destinations = $derived.by(() => {
    if (this.#prompt?.kind !== "folder") return [];
    const words = this.#prompt.query
      .toLowerCase()
      .split(/[\s/]+/u)
      .filter(Boolean);
    return this.#folders.filter(({ path }) =>
      words.every((word) => path.toLowerCase().includes(word)),
    );
  });

  readonly isFull = $derived.by(() => {
    const node = this.#host.selected()?.node ?? -1;
    const sheet = this.#host.sheet();
    return sheet !== undefined && node >= 0 && freeBit(sheet, node) === undefined;
  });

  #pushText({ count, step, pushed }: Plan) {
    return pushed && `Push ${count}\u3000${stepText(step)}`;
  }

  // The chosen registers

  pick(node: number) {
    this.#isPicked = true;
    this.#anchor = node;
    this.#prompt = undefined;
    this.#host.choose([node]);
  }

  toggle(node: number) {
    const { chosen } = this;
    if (chosen.length === 0) this.pick(node);
    else {
      this.#anchor = node;
      this.#prompt = undefined;
      this.#isPicked = true;
      this.#host.choose(
        chosen.includes(node) ? chosen.filter((one) => one !== node) : [...chosen, node],
      );
    }
  }

  /** A range starts at the selected register, unless there is one already. */
  startRange() {
    if (this.chosen.length > 0 && this.#anchor >= 0) return;
    const node = this.#host.selected()?.node;
    this.#anchor = node ?? -1;
    if (node !== undefined) this.#host.choose([node]);
  }

  /** Chooses the registers from the first one of the range to this one. */
  extendTo(node: number) {
    this.startRange();
    if (this.#anchor < 0) this.#anchor = node;
    this.#isPicked = true;
    this.#prompt = undefined;
    this.#host.choose(this.#host.between(this.#anchor, node));
  }

  /** A command without a choice is for the selected register. */
  #chooseSelected() {
    if (this.chosen.length > 0) return true;
    const node = this.#host.selected()?.node;
    if (node === undefined) return false;
    this.#isPicked = false;
    this.#host.choose([node]);
    return true;
  }

  // The questions

  #ask(prompt: Prompt | undefined) {
    this.#refusal = undefined;
    this.#isTried = false;
    this.#prompt = prompt;
  }

  askAddress() {
    if (!this.#host.editing.commit() || !this.#chooseSelected()) return;
    this.#ask({ kind: "move", address: addressText(this.#host.addressOf(this.first)) });
  }

  askFolder() {
    if (!this.#host.editing.commit() || !this.#chooseSelected()) return;
    this.#ask({ kind: "folder", query: "" });
    this.#host.askFolder();
  }

  askDelete() {
    if (this.#host.editing.commit() && this.#chooseSelected()) this.#ask({ kind: "delete" });
  }

  /** Asks for a register after another one, or after the selected one. */
  askRegister(after = this.#host.selected()?.node ?? -1) {
    const sheet = this.#host.sheet();
    if (!sheet || !this.#host.editing.commit()) return;
    this.#host.choose([]);
    const place = after < 0 ? (membersOf(sheet, -1).at(-1) ?? -1) : after;
    const names = new Set(membersOf(sheet, sheet.parent(place)).map((node) => sheet.name(node)));
    let number = sheet.registers;
    while (names.has(`REG_${number}`)) number += 1;
    const address = freeAddress(sheet, place) + this.#shiftOf(place);
    this.#ask({ kind: "add", after: place, name: `REG_${number}`, address: addressText(address) });
  }

  /** What the open elements around a register add to its address. */
  #shiftOf(node: number) {
    return node < 0 ? 0n : this.#host.addressOf(node) - (this.#host.sheet()?.address(node) ?? 0n);
  }

  /** A new value for one of the boxes of the question. */
  answer(value: { readonly name?: string; readonly address?: string; readonly query?: string }) {
    if (this.#prompt) this.#ask({ ...this.#prompt, ...value });
  }

  say(text: string, { isWrong = false, canUndo = false } = {}) {
    this.#ask({ kind: "said", text, isWrong, canUndo });
  }

  /** A message goes with the next thing that the user does. Gives `true` if there was one. */
  forget() {
    const isThere = this.#prompt?.kind === "said";
    if (isThere) this.#ask(undefined);
    return isThere;
  }

  /** Leaves the question, and then the choice. Gives `false` if there is none. */
  cancel() {
    const { isActive } = this;
    const isAsking = this.#prompt !== undefined && this.#prompt.kind !== "said";
    if (!isAsking || !this.#isPicked) this.#host.choose([]);
    this.#ask(undefined);
    return isActive;
  }

  // The edits

  #send(edits: readonly (MapEdit | undefined)[], done: () => Promise<void>) {
    const placed = edits.filter((edit) => edit !== undefined);
    if (this.isBusy || placed.length === 0) return;
    if (placed.length < edits.length) {
      this.say("Source changed", { isWrong: true });
      return;
    }
    this.isBusy = true;
    this.#refusal = undefined;
    this.#host.change(placed, (refusal) => {
      this.isBusy = false;
      if (refusal === undefined) {
        this.#host.choose([]);
        this.#ask(undefined);
        void done();
      } else if (this.#prompt?.kind === "move" || this.#prompt?.kind === "add") {
        this.#refusal = refusal;
      } else this.say(refusal, { isWrong: true });
    });
  }

  #sendPlan({ offsets, count }: Plan, nodes: readonly number[], address: bigint) {
    const edits = [...offsets].map(([node, offset]): MapEdit | undefined => {
      const at = this.#host.declared({ node, field: -1 });
      return at && { kind: "offset", at, offset };
    });
    const label = `Move ${nodes.length} → ${addressText(address)}${count > 0 ? ` · Push ${count}` : ""}`;
    this.#sendAndShow(edits, label);
  }

  /** The selection follows its register through the edit. */
  #sendAndShow(edits: readonly (MapEdit | undefined)[], label: string) {
    this.#send(edits, async () => {
      const node = this.#host.selected()?.node;
      if (node !== undefined) await this.#host.show(node);
      this.say(label, { canUndo: true });
    });
  }

  move() {
    const plan = this.#plan;
    if (typeof plan !== "object" || this.#prompt?.kind !== "move") return;
    const parsed = parseNumber(this.#prompt.address, "hex");
    if ("error" in parsed) return;
    this.#host.select(this.first);
    this.#sendPlan(plan, this.chosen, parsed.value);
  }

  /** Moves the open register to the address in its box, and the ones there out of the way. */
  pushAway() {
    const { editing, selected } = this.#host;
    const node = selected()?.node;
    const { push } = this;
    const address = editing.takenAddress;
    if (!push || node === undefined || address === undefined) return;
    editing.cancel();
    this.#sendPlan(push.plan, [node], address);
  }

  /** The user left the address in the box, so it goes back. */
  leavePush() {
    if (!this.isBusy) this.#host.editing.cancel();
  }

  delete() {
    const { chosen, first } = this;
    const sheet = this.#host.sheet();
    if (!sheet || first < 0) return;
    const last = chosen.at(-1) ?? first;
    const [next, previous] = [last + 1, chosen[0] ?? first];
    const isFree = (node: number) => sheet.isRegister(node) && !chosen.includes(node);
    let neighbour = next;
    while (neighbour < sheet.size && !isFree(neighbour)) neighbour += 1;
    if (neighbour >= sheet.size) {
      neighbour = previous - 1;
      while (neighbour >= 0 && !isFree(neighbour)) neighbour -= 1;
    }
    if (neighbour >= 0) this.#host.select(neighbour);
    const edits = chosen.map((node): MapEdit | undefined => {
      const at = this.#host.declared({ node, field: -1 });
      return at && { kind: "delete", at };
    });
    this.#sendAndShow(edits, `Delete ${plural(chosen.length)}`);
  }

  moveTo(folder: string) {
    const { chosen, first } = this;
    const sheet = this.#host.sheet();
    if (!sheet || first < 0) return;
    const path = folder.split(" / ").filter(Boolean);
    const prompt = this.#prompt;
    const name =
      prompt?.kind === "drag" && prompt.isFolder ? `Merge ${prompt.from}` : `Move ${chosen.length}`;
    this.#host.select(first);
    const edits = chosen
      .filter((node) => sheet.folder(node) !== folder)
      .map((node): MapEdit | undefined => {
        const at = this.#host.declared({ node, field: -1 });
        return at && { kind: "folder", at, path };
      });
    this.#sendAndShow(edits, `${name} → ${folder}`);
  }

  addRegister() {
    const sheet = this.#host.sheet();
    const register = this.#newRegister;
    if (!sheet || this.#prompt?.kind !== "add" || !register) return;
    this.#isTried = true;
    if ("wrong" in register) return;
    const { after } = this.#prompt;
    const { name } = register;
    const address = register.address - this.#shiftOf(after);
    const at = after < 0 ? undefined : this.#host.declared({ node: after, field: -1 });
    const parent = after < 0 ? -1 : sheet.parent(after);
    const offset = address - sheet.address(parent);
    const edit: MapEdit = { kind: "addRegister", at, name, offset };
    this.#send([after >= 0 && !at ? undefined : edit], async () => {
      const changed = this.#host.sheet();
      const added = changed?.atAddress(address).find((node) => changed.name(node) === name);
      if (added !== undefined) await this.#host.open(added, -1);
    });
  }

  // The fields

  addField() {
    const { sheet, selected, declared, editing } = this.#host;
    const map = sheet();
    const node = selected()?.node;
    if (!map || node === undefined || !editing.commit()) return;
    const free = freeBit(map, node);
    const at = declared({ node, field: -1 });
    if (free === undefined || !at) return;
    const { msb: bit } = map.numbered(node, { msb: free, lsb: free });
    const names = new Set(map.fields(node).map(({ name }) => name));
    let name = `FIELD_${bit}`;
    while (names.has(name)) name += "_";
    this.#send([{ kind: "addField", at, name, bit }], () => this.#openField(name));
  }

  #openField(name: string) {
    const node = this.#host.selected()?.node ?? -1;
    const field =
      this.#host
        .sheet()
        ?.fields(node)
        .findIndex((one) => one.name === name) ?? -1;
    return this.#host.open(node, field);
  }

  removeField(field: number) {
    const { sheet, selected, declared } = this.#host;
    const map = sheet();
    const node = selected()?.node;
    if (!map || node === undefined) return;
    if (map.fieldCount(node) === 1) {
      this.say(`Last field · ${map.name(node)}`, { isWrong: true });
      return;
    }
    const { name } = map.field(node, field);
    const at = declared({ node, field });
    this.#send([at && { kind: "delete", at }], async () => {
      const last = (this.#host.sheet()?.fieldCount(node) ?? 1) - 1;
      await this.#host.open(node, Math.min(field, last));
      this.say(`Removed ${name}`, { canUndo: true });
    });
  }

  // Drag and drop

  dragRegister(node: number) {
    const sheet = this.#host.sheet();
    if (!sheet) return;
    if (!this.chosen.includes(node)) this.#host.choose([node]);
    this.#isPicked = false;
    this.#ask({ kind: "drag", from: sheet.name(node), isFolder: false });
  }

  dragFolder(folder: string) {
    const sheet = this.#host.sheet();
    if (!sheet) return;
    const nodes = Array.from({ length: sheet.size }, (_, node) => node);
    this.#host.choose(
      nodes.filter((node) => sheet.isRegister(node) && sheet.folder(node) === folder),
    );
    this.#isPicked = false;
    this.#ask({ kind: "drag", from: folder, isFolder: true });
  }

  /** Gives `false` if the folder cannot take what the user drags. */
  dragOver(folder: string) {
    if (this.#prompt?.kind !== "drag") return false;
    this.#prompt = { ...this.#prompt, to: folder };
    return !this.isBadTarget;
  }

  readonly isBadTarget = $derived.by(() => {
    const prompt = this.#prompt;
    if (prompt?.kind !== "drag" || prompt.to === undefined) return true;
    return prompt.isFolder && isInside(prompt.to, prompt.from);
  });

  drop() {
    if (this.#prompt?.kind !== "drag" || this.#prompt.to === undefined || this.isBadTarget) return;
    const sheet = this.#host.sheet();
    const { to } = this.#prompt;
    if (this.chosen.every((node) => sheet?.folder(node) === to)) this.cancel();
    else this.moveTo(to);
  }

  endDrag() {
    if (this.#prompt?.kind === "drag" && !this.isBusy) this.cancel();
  }
}
