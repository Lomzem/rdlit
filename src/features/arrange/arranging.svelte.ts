import {
  bitsAfter,
  fieldMovesIn,
  sharedText,
  type Part,
  type Declaration,
  type Declared,
  type ElementOf,
  type MapEdit,
  type Settle,
  type Sheet,
} from "#features/compile";
import { addressText, parseNumber, pathOf, type Editing } from "#features/edit";
import { Newest, type Calculation } from "#lib/calculation.svelte.ts";
import {
  destinationsOf,
  distanceText,
  firstAddress,
  firstOf,
  freeBit,
  parseRegister,
  placeAfter,
  planDeletion,
  planMove,
  type Plan,
  type ReadRegister,
} from "./plan.ts";

/** What the commands need from the file and the map around them. */
export interface ArrangeHost {
  readonly sheet: () => Sheet | undefined;
  readonly selected: () => Declaration | undefined;
  /** The registers that the user chose, in the order of the text. */
  readonly chosen: () => readonly number[];
  readonly choose: (nodes: readonly number[]) => void;
  /** The open element of a container. */
  readonly elementOf: ElementOf;
  readonly declared: (declaration: Declaration) => Declared | undefined;
  /** How many assignments go with these registers, or nothing until the answer comes. */
  readonly assignmentsTo: (nodes: readonly number[]) => number | undefined;
  /** Asks what the page needs, such as the assignments to the ones in `deleting`. */
  readonly ask: () => void;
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

/** What a command asks. Without one of these it shows the chosen registers, if there are any. */
export type Prompt =
  | { readonly kind: "pick" }
  | {
      readonly kind: "add";
      readonly after: number;
      readonly axisScroll: number | undefined;
      readonly name: string;
      readonly address: string;
    }
  | { readonly kind: "move"; readonly address: string }
  | { readonly kind: "folder"; readonly query: string }
  | { readonly kind: "delete"; readonly isEager: boolean }
  | {
      readonly kind: "drag";
      readonly from: string;
      readonly isFolder: boolean;
      readonly to?: string | undefined;
    }
  /** A result or a refusal. The next key or click removes it. */
  | {
      readonly kind: "said";
      readonly text: string;
      readonly isWrong: boolean;
      readonly canUndo: boolean;
    };

function plural(count: number, thing = "register") {
  return `${count} ${thing}${count === 1 ? "" : "s"}`;
}

/** The old and the new address of a pushed register, without the digits that they share. */
function placesOf({ from, to }: NonNullable<Plan["pushed"]>) {
  return { from: addressText(from).slice(-4), to: addressText(to).slice(-4) };
}

function isInside(folder: string, around: string) {
  return folder === around || folder.startsWith(`${around} / `);
}

interface FieldInput {
  readonly node: number;
  text?: string;
  after: "edit" | "next" | "previous" | "leave";
}

/** The commands that add, move and delete registers and fields, and what they ask. */
export class Arranging {
  readonly #host: ArrangeHost;
  #prompt = $state.raw<Prompt>();
  /** What the library has against the last try, until the next one. */
  #refusal = $state<string>();
  /** Takes the last command back while the text does not have it. */
  #pending = $state.raw<{ drop: () => boolean; field: FieldInput | undefined }>();
  /** Whether the user chose the registers, so that they stay chosen after Cancel. */
  #isPicked = false;
  /** Where a range starts. */
  #anchor = -1;

  constructor(host: ArrangeHost) {
    this.#host = host;
  }

  readonly prompt = $derived(this.#prompt);
  /** The user said yes to a deletion before the strip could tell what goes with it. */
  readonly #isEager = $derived(this.#prompt?.kind === "delete" && this.#prompt.isEager);
  /** A command is on its way to the text, so a second Enter does nothing. */
  readonly isBusy = $derived(this.#pending !== undefined || this.#isEager);
  readonly isPicking = $derived(this.#prompt?.kind === "pick");
  /** Whether a command has a question. It takes the keys of the map until it goes. */
  readonly hasQuestion = $derived.by(
    () =>
      this.push !== undefined ||
      (this.#prompt !== undefined && !this.isPicking && this.#prompt.kind !== "said"),
  );
  /** Whether the strip waits for an answer, or for a command to the chosen registers. */
  readonly isAsking = $derived.by(
    () => this.isPicking || this.chosen.length > 0 || this.hasQuestion,
  );
  readonly chosen = $derived.by(() => this.#host.chosen());

  /** The chosen register with the lowest address, which the others follow. */
  readonly first = $derived.by(() => {
    const sheet = this.#host.sheet();
    return sheet ? firstOf(sheet, this.chosen) : -1;
  });

  readonly #typedAddress = $derived.by(() =>
    this.#prompt?.kind === "move" ? parseNumber(this.#prompt.address, "hex") : undefined,
  );
  readonly #newestPlan = new Newest<Plan | string>();
  /** The plan and the new register follow the keys in a large map. */
  readonly #planning = $derived.by(() => {
    const sheet = this.#host.sheet();
    const parsed = this.#typedAddress;
    const isThere = sheet && this.first >= 0 && parsed && "value" in parsed;
    if (!isThere) return this.#newestPlan.ask(undefined);
    const { elementOf } = this.#host;
    const target = { address: parsed.value, elementOf };
    return this.#newestPlan.ask(planMove(sheet, this.chosen, target));
  });
  readonly #plan = $derived.by((): Plan | string | undefined => {
    const parsed = this.#typedAddress;
    return parsed && "error" in parsed ? parsed.error : this.#planning?.value;
  });
  readonly #newestRegister = new Newest<ReadRegister>();
  readonly #reading = $derived.by(() => {
    const sheet = this.#host.sheet();
    if (!sheet || this.#prompt?.kind !== "add") return this.#newestRegister.ask(undefined);
    const { after, name, address } = this.#prompt;
    const { elementOf } = this.#host;
    return this.#newestRegister.ask(parseRegister(sheet, after, { name, address, elementOf }));
  });
  readonly #newRegister = $derived(this.#reading?.value);

  /** The registers that leave their place for a move, with the text of the button. */
  readonly pushText = $derived.by(() => {
    const plan = this.#plan;
    return typeof plan === "object" ? this.#pushText(plan) : undefined;
  });
  /** What is wrong with the command. */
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

  readonly #deletion = $derived.by(() => {
    const sheet = this.#host.sheet();
    return sheet && this.#prompt?.kind === "delete" ? planDeletion(sheet, this.chosen) : undefined;
  });
  /** The deletion that the strip asks about. */
  readonly #possible = $derived.by(() => {
    const deletion = this.#deletion;
    return typeof deletion === "object" && !("last" in deletion) ? deletion : undefined;
  });
  /** What the page has to know the assignments to. */
  readonly deleting = $derived.by(() => this.#possible?.nodes);
  readonly #assignments = $derived.by(
    () => this.deleting && this.#host.assignmentsTo(this.deleting),
  );
  /** What a deletion takes with the chosen registers. */
  readonly losses = $derived.by((): readonly string[] => {
    const sheet = this.#host.sheet();
    if (!sheet || !this.#possible) return [];
    const { containers } = this.#possible;
    const assignments = this.#assignments ?? 0;
    const all = containers.map((node) => sheet.name(node));
    const names = containers.map((node, index) => {
      const name = all[index] ?? "";
      const isAlone = all.indexOf(name) === all.lastIndexOf(name);
      return `${sheet.kind(node)} ${isAlone ? name : sheet.path(node)}`;
    });
    return assignments > 0 ? [...names, plural(assignments, "assignment")] : names;
  });

  readonly #newestPush = new Newest<Plan | string>();
  readonly #pushing = $derived.by(() => {
    const { editing, sheet, selected, elementOf } = this.#host;
    const node = selected()?.node ?? -1;
    const map = sheet();
    const address = editing.takenAddress;
    if (!map || node < 0 || address === undefined) return this.#newestPush.ask(undefined);
    return this.#newestPush.ask(planMove(map, [node], { address, elementOf }));
  });
  /** What an address in the open register would push, if it is in use. */
  readonly push = $derived.by(() => {
    const map = this.#host.sheet();
    const plan = this.#pushing?.value;
    if (!map || typeof plan !== "object" || !plan.pushed) return undefined;
    return {
      name: map.name(plan.pushed.node),
      ...placesOf(plan.pushed),
      text: this.#pushText(plan),
      plan,
    };
  });

  /** The registers whose text a command changes. */
  readonly #written = $derived.by(() => {
    if (this.#prompt?.kind === "add") return this.#prompt.after < 0 ? [] : [this.#prompt.after];
    return this.push ? [this.#host.selected()?.node ?? -1] : this.chosen;
  });
  /** What moves with a command, because its place follows from what the command changes. */
  readonly #also = $derived.by(() => {
    const [plan, register] = [this.#plan, this.#newRegister];
    if (this.push) return this.push.plan.also;
    if (typeof plan === "object") return plan.also;
    if (this.#possible) return this.#possible.also;
    return register && !("wrong" in register) ? register.also : undefined;
  });
  /** What else a command changes: `port_t × 2 + Q1`. The text of a register can make several. */
  readonly shared = $derived.by((): readonly Part[] => {
    const sheet = this.#host.sheet();
    const all = this.#written.map((node) => sheet?.sharedBy({ node, field: -1 }, "name"));
    const uses = sharedText(all.find((one) => (one?.uses.length ?? 0) > 1));
    const also = this.#also?.label ?? [];
    if (uses === undefined) return also;
    return [{ text: also.length > 0 ? `${uses} ` : uses, isName: false }, ...also];
  });

  /** Whether a command is active. */
  readonly isActive = $derived(
    this.#prompt !== undefined || this.chosen.length > 0 || this.push !== undefined,
  );

  readonly hasStrip = $derived(this.isActive && this.#prompt?.kind !== "add");

  readonly #isMoving = $derived(this.#prompt?.kind === "folder");
  readonly #folders = $derived.by(() => {
    const sheet = this.#host.sheet();
    return sheet && this.#isMoving ? destinationsOf(sheet, this.chosen) : [];
  });
  readonly #typed = $derived.by(() => {
    const query = this.#prompt?.kind === "folder" ? this.#prompt.query.trim() : "";
    return { query, path: pathOf(query).join(" / ") };
  });
  /** The folders that match what the user typed. The one with exactly that path comes first. */
  readonly destinations = $derived.by(() => {
    const { query, path: typed } = this.#typed;
    const words = query
      .toLowerCase()
      .split(/[\s/]+/u)
      .filter(Boolean);
    const found = this.#folders.filter(({ path }) =>
      words.every((word) => path.toLowerCase().includes(word)),
    );
    // A folder can have a slash in its name.
    const isExact = ({ path }: { path: string }) => path === typed || path === query;
    const exact = found.filter(isExact);
    return exact.length === 0 ? found : [...exact, ...found.filter((one) => !isExact(one))];
  });

  /** The typed path if no folder has it yet, so that the user can make one. */
  readonly newFolder = $derived.by(() => {
    const { query, path } = this.#typed;
    const sheet = this.#host.sheet();
    const all = [
      ...this.#folders.map((folder) => folder.path),
      ...this.chosen.map((node) => sheet?.group(node)),
    ];
    return path === "" || all.includes(path) || all.includes(query) ? undefined : path;
  });
  /** The folder that Enter in the search takes. The list marks it. */
  readonly destination = $derived.by(() => {
    if (this.#typed.path === "") return undefined;
    return this.destinations[0]?.path ?? this.newFolder;
  });

  readonly isFull = $derived.by(() => {
    const node = this.#host.selected()?.node ?? -1;
    const sheet = this.#host.sheet();
    return sheet !== undefined && node >= 0 && freeBit(sheet, node) === undefined;
  });

  #pushText({ count, distance, pushed }: Plan) {
    if (!pushed) return undefined;
    if (distance !== undefined) return `Push ${count}\u3000${distanceText(distance)}`;
    const { from, to } = placesOf(pushed);
    return `Push ${count}\u3000${from} → ${to}`;
  }

  // The chosen registers

  beginPicking() {
    this.#ask({ kind: "pick" });
  }

  pickAll() {
    const sheet = this.#host.sheet();
    if (!sheet) return;
    const nodes = Array.from({ length: sheet.size }, (_, node) => node);
    this.#isPicked = true;
    this.#anchor = -1;
    this.#ask(undefined);
    this.#host.choose(nodes.filter((node) => sheet.isRegister(node)));
  }

  pick(node: number) {
    this.#isPicked = true;
    this.#anchor = node;
    this.#ask(undefined);
    this.#host.choose([node]);
  }

  toggle(node: number) {
    const { chosen } = this;
    if (chosen.length === 0) this.pick(node);
    else {
      this.#anchor = node;
      this.#ask(undefined);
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
    this.#ask(undefined);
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
    const { sheet, elementOf } = this.#host;
    const address = sheet()?.addressIn(this.first, elementOf) ?? 0n;
    this.#ask({ kind: "move", address: addressText(address) });
  }

  askFolder() {
    if (!this.#host.editing.commit() || !this.#chooseSelected()) return;
    this.#ask({ kind: "folder", query: "" });
    this.#host.askFolder();
  }

  askDelete() {
    if (!this.#host.editing.commit() || !this.#chooseSelected()) return;
    this.#ask({ kind: "delete", isEager: false });
    const deletion = this.#deletion;
    if (!deletion || (typeof deletion === "object" && !("last" in deletion))) {
      this.#host.ask();
      return;
    }
    this.#leave();
    if (typeof deletion === "string") this.say(deletion, { isWrong: true });
    else this.say(["Last register", deletion.last].filter(Boolean).join(" · "), { isWrong: true });
  }

  /** Asks for a register after another one, or after the selected one. */
  askRegister(after = this.#host.selected()?.node ?? -1, axisScroll?: number) {
    const sheet = this.#host.sheet();
    if (!sheet || !this.#host.editing.commit()) return;
    this.#host.choose([]);
    const place = placeAfter(sheet, after);
    const names = new Set(sheet.membersOf(sheet.parent(place)).map((node) => sheet.name(node)));
    let number = sheet.registers;
    while (names.has(`REG_${number}`)) number += 1;
    const address = firstAddress(sheet, place, this.#host.elementOf);
    if (typeof address === "string") {
      this.say(address, { isWrong: true });
      return;
    }
    this.#ask({
      kind: "add",
      after: place,
      axisScroll,
      name: `REG_${number}`,
      address: addressText(address),
    });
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

  /**
   * Takes back a command that the text does not have yet. Else it leaves the question, and then the
   * choice. Gives `false` if there is none of them.
   */
  cancel() {
    if (this.#pending?.drop() || this.dropPending()) return true;
    const { isActive } = this;
    this.#leave();
    return isActive;
  }

  /** Takes back a deletion that waits for its assignments before it reaches the compiler. */
  dropPending() {
    if (!this.#isEager) return false;
    this.#return();
    return true;
  }

  #leave() {
    const isAsking = this.#prompt !== undefined && this.#prompt.kind !== "said";
    if (!isAsking || !this.#isPicked) this.#host.choose([]);
    this.#ask(undefined);
  }

  /** The command selected another register, but the choice is still there. A draft keeps its box. */
  #return() {
    const first = this.#host.editing.box === undefined ? this.first : -1;
    if (first >= 0) this.#host.select(first);
    this.#leave();
    if (first >= 0) void this.#host.show(first);
  }

  // The edits

  /** After the edits, `done` hears how many assignments went with them. */
  #send(
    edits: readonly (MapEdit | undefined)[],
    done: (assignments: number) => Promise<void>,
    field?: FieldInput,
  ) {
    const placed = edits.filter((edit) => edit !== undefined);
    if (this.isBusy || placed.length === 0) return;
    if (placed.length < edits.length) {
      this.say("Source changed", { isWrong: true });
      return;
    }
    this.#refusal = undefined;
    const drop = this.#host.change(placed, (ending) => {
      this.#pending = undefined;
      if (ending.how === "refused") this.#refuse(ending.reason);
      else if (ending.how === "dropped") this.#return();
      else {
        this.#host.choose([]);
        this.#ask(undefined);
        void done(ending.assignments);
      }
    });
    this.#pending = { drop, field };
  }

  /** A question with a value stays, so that the user can give another one. */
  #refuse(reason: string) {
    const kind = this.#prompt?.kind;
    if (kind === "move" || kind === "add") this.#refusal = reason;
    else this.say(reason, { isWrong: true });
  }

  #sendPlan({ offsets, addresses, count, also }: Plan, nodes: readonly number[], address: bigint) {
    const edits = [...offsets].map(([node, offset]): MapEdit | undefined => {
      const at = this.#host.declared({ node, field: -1 });
      const placed = addresses.get(node);
      return at && { kind: "offset", at, offset, address: placed, also: also.told };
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

  /** Waits for what the question means, unless the user goes on with something else. */
  async #known<T>(read: () => Calculation<T> | undefined) {
    const prompt = this.#prompt;
    for (let one = read(); one; one = read()) {
      const value = await one.done;
      if (this.#prompt !== prompt) return undefined;
      // A new map stops it, and asks again.
      if (value !== undefined) return value;
    }
    return undefined;
  }

  async move() {
    const shown = this.#plan;
    const plan = shown ?? (await this.#known(() => this.#planning));
    // The button has to say first how many registers a move pushes.
    if (shown === undefined && typeof plan === "object" && plan.pushed) return;
    const parsed = this.#typedAddress;
    if (typeof plan !== "object" || !parsed || "error" in parsed) return;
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

  /** The compiler has a new answer. The strip has to tell first what goes with the registers. */
  update() {
    if (this.#prompt?.kind !== "delete") return;
    if (this.chosen.length === 0 || !this.#possible) {
      this.#leave();
      return;
    }
    if (!this.#prompt.isEager || this.#assignments === undefined) return;
    this.#prompt = { kind: "delete", isEager: false };
    if (this.#assignments === 0) this.delete();
  }

  delete() {
    const { chosen, first } = this;
    const deletion = this.#possible;
    const assignments = this.#assignments;
    const sheet = this.#host.sheet();
    if (!sheet || !deletion || this.isBusy) return;
    if (assignments === undefined) {
      this.#prompt = { kind: "delete", isEager: true };
      this.#host.ask();
      return;
    }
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
    const edits = deletion.nodes.map((node): MapEdit | undefined => {
      const at = this.#host.declared({ node, field: -1 });
      return at && { kind: "delete", at, also: deletion.also.told, assignments };
    });
    this.#sendAndShow(edits, [`Delete ${plural(chosen.length)}`, ...this.losses].join(" · "));
  }

  readonly canUngroup = $derived.by(() => {
    const sheet = this.#host.sheet();
    if (!sheet) return false;
    const grouped = this.chosen.filter((node) => sheet.hasGroup(node));
    return grouped.length > 0 && grouped.every((node) => sheet.mayClearGroup(node));
  });

  moveTo(folder: string) {
    const { chosen, first } = this;
    const sheet = this.#host.sheet();
    if (!sheet || first < 0) return;
    const path = folder.split(" / ").filter(Boolean);
    const prompt = this.#prompt;
    const name =
      prompt?.kind === "drag" && prompt.isFolder ? `Merge ${prompt.from}` : `Move ${chosen.length}`;
    const changed = chosen.filter((node) => sheet.group(node) !== (folder || undefined));
    if (changed.length === 0) {
      this.cancel();
      return;
    }
    this.#host.select(first);
    const edits = changed.map((node): MapEdit | undefined => {
      const at = this.#host.declared({ node, field: -1 });
      return at && { kind: "folder", at, path };
    });
    this.#sendAndShow(edits, folder ? `${name} → ${folder}` : `Ungroup ${edits.length}`);
  }

  async addRegister(again?: () => boolean) {
    const register = this.#newRegister ?? (await this.#known(() => this.#reading));
    const sheet = this.#host.sheet();
    if (!sheet || this.#prompt?.kind !== "add" || !register || !this.#host.editing.canEdit) return;
    this.#isTried = true;
    if ("wrong" in register) return;
    const { after } = this.#prompt;
    const { name, offset, address, width, also } = register;
    const at = after < 0 ? undefined : this.#host.declared({ node: after, field: -1 });
    const parent = after < 0 ? -1 : sheet.parent(after);
    const path = parent < 0 ? name : `${sheet.path(parent)}.${name}`;
    const size = width === undefined ? {} : { width };
    const place = { offset, address };
    const edit: MapEdit = { kind: "addRegister", at, name, ...place, ...size, also: also.told };
    this.#send([after >= 0 && !at ? undefined : edit], async () => {
      // Its container can have moved, so the address does not find it.
      const added = this.#host.sheet()?.nodeAt(path) ?? -1;
      if (added < 0) return;
      if (!again) await this.#host.open(added, -1);
      else if (this.#host.editing.canEdit && again()) {
        this.#host.select(added);
        this.askRegister(added);
      }
    });
  }

  // The fields

  typeFieldName(node: number, key: string, shift: boolean) {
    const input = this.#pending?.field;
    if (!input || input.after === "leave" || input.node !== node) return false;
    if (key !== "Enter" && key !== "Backspace" && !/^\w$/u.test(key)) return false;
    if (input.after !== "edit") return true;
    const name = input.text ?? "";
    if (key === "Enter") input.after = shift ? "previous" : "next";
    else if (key === "Backspace") input.text = name.slice(0, -1);
    else input.text = name + key;
    return true;
  }

  leaveFieldName() {
    const input = this.#pending?.field;
    if (input) input.after = "leave";
  }

  addField(fromKeyboard = false) {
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
    const input: FieldInput | undefined = fromKeyboard ? { node, after: "edit" } : undefined;
    this.#send(
      [{ kind: "addField", at, name, bit }],
      () => this.#openField(node, name, input),
      input,
    );
  }

  async #openField(node: number, name: string, input?: FieldInput) {
    const { selected, sheet, editing, open } = this.#host;
    if (input?.after === "leave" || selected()?.node !== node) return;
    const fields = sheet()?.fields(node);
    const field = fields?.findIndex((one) => one.name === name) ?? -1;
    if (field < 0) return;
    await open(node, field);
    const current = selected();
    if (!input || current?.node !== node || current.field !== field) return;
    if (sheet()?.fields(node)[field]?.name !== name) return;
    if (input.text !== undefined) editing.type({ field, key: "field" }, input.text);
    if (input.after === "edit" || !editing.commit()) return;
    const next = field + (input.after === "next" ? 1 : -1);
    await open(node, fields?.[next] ? next : -1);
  }

  /** What moves to the place of a field that goes away, or why that is not known. */
  movesWithout(field: number) {
    const map = this.#host.sheet();
    const node = this.#host.selected()?.node ?? -1;
    if (!map || node < 0) return undefined;
    const own = { node, field };
    const behind = bitsAfter(map, own, map.startOf(own));
    if (behind.size === 0) return undefined;
    const unseen = [...behind.keys()].find((at) => map.isBehindUnseen({ node, field: at }));
    if (unseen !== undefined) return `Hidden before ${map.nameOf({ node, field: unseen })}`;
    const nodes = map.sharedBy(own, "bits").uses.map((use) => use.node);
    return fieldMovesIn(map, behind, nodes);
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
    const also = this.movesWithout(field);
    if (typeof also === "string") {
      this.say(also, { isWrong: true });
      return;
    }
    this.#send([at && { kind: "delete", at, also: also?.told ?? [] }], async (assignments) => {
      const last = (this.#host.sheet()?.fieldCount(node) ?? 1) - 1;
      await this.#host.open(node, Math.min(field, last));
      const lost = assignments > 0 ? ` · ${plural(assignments, "assignment")}` : "";
      this.say(`Removed ${name}${lost}`, { canUndo: true });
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

  dragFolder(first: number) {
    const sheet = this.#host.sheet();
    if (!sheet) return;
    const group = sheet.group(first);
    const nodes = Array.from({ length: sheet.size }, (_, node) => node);
    this.#host.choose(
      nodes.filter(
        (node) =>
          sheet.isRegister(node) &&
          sheet.group(node) === group &&
          (group !== undefined || sheet.parent(node) === sheet.parent(first)),
      ),
    );
    this.#isPicked = false;
    this.#ask({ kind: "drag", from: sheet.folder(first), isFolder: group !== undefined });
  }

  /** Gives `false` if the folder cannot take what the user drags. */
  dragOver(node: number) {
    if (this.#prompt?.kind !== "drag") return false;
    const sheet = this.#host.sheet();
    const to = sheet?.isRegister(node) ? (sheet.group(node) ?? "") : undefined;
    this.#prompt = { ...this.#prompt, to };
    return !this.isBadTarget;
  }

  readonly isBadTarget = $derived.by(() => {
    const prompt = this.#prompt;
    if (prompt?.kind !== "drag" || prompt.to === undefined) return true;
    if (prompt.to === "") return !this.canUngroup;
    return prompt.isFolder && isInside(prompt.to, prompt.from);
  });

  drop() {
    if (this.#prompt?.kind !== "drag" || this.#prompt.to === undefined || this.isBadTarget) return;
    this.moveTo(this.#prompt.to);
  }

  endDrag() {
    if (this.#prompt?.kind === "drag" && !this.isBusy) this.cancel();
  }
}
