import type { DocumentId } from "#features/documents";
import type { Session } from "./harness.ts";
import type { DiskStep, JournalStep, Move } from "./moves.ts";

const BIG = "#".repeat(4 * 1024 * 1024);
const LIMIT = 10_000;
const LONGER_THAN_A_TIMESTAMP = 3;

export async function until(what: string, reached: () => unknown) {
  const deadline = performance.now() + LIMIT;
  while (!reached()) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve));
  }
}

/** Fails with the place in the trace when a call of the module does not end. */
export function ended<T>(what: string, call: Promise<T>) {
  const late = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error(`Timed out: ${what}`)), LIMIT);
  });
  return Promise.race([call, late]);
}

export function agree(at: string, actual: unknown, wanted: unknown) {
  const [has, model] = [JSON.stringify(actual), JSON.stringify(wanted)];
  if (has !== model) throw new Error(`${at}: the module has ${has}, the model ${model}`);
}

function hasHarness(inside: Window | null): inside is Window & typeof globalThis {
  return inside !== null && "rdlit" in inside;
}

/** Each tab is a frame, and removing the frame is a crash. */
export async function openFrame() {
  const frame = document.createElement("iframe");
  frame.src = "/";
  document.body.append(frame);
  await until("a loaded frame", () => hasHarness(frame.contentWindow));
  const inside = frame.contentWindow;
  if (!hasHarness(inside)) throw new Error("The frame went away");
  return { frame, inside: inside.rdlit };
}

class JournalTab {
  readonly #frame: HTMLIFrameElement;
  readonly #gate: typeof rdlit.gate;
  readonly #session: Promise<Session>;
  #opened: Session | undefined;
  #before: string | undefined;
  #shown: string[] = [];
  #reads = 0;
  #closing: Promise<void> | undefined;
  answer: Promise<string> | undefined;

  private constructor(frame: HTMLIFrameElement, inside: typeof rdlit, id: DocumentId) {
    this.#frame = frame;
    this.#gate = inside.gate;
    this.#session = inside.open(id).then((session) => this.#follow(session));
  }

  static async open(id: DocumentId) {
    const { frame, inside } = await openFrame();
    inside.gate.holdTransactions();
    inside.gate.holdNews();
    return new JournalTab(frame, inside, id);
  }

  #follow(session: Session) {
    session.subscribe(({ view }) => this.#shown.push(view.storage.state));
    this.#opened = session;
    return session;
  }

  view() {
    if (!this.#opened) return undefined;
    const { access, storage, storedRevision, canUndo, canRedo } = this.#opened.view();
    const text = this.#opened.text().replaceAll(BIG, "").split(";").filter(Boolean).join(",");
    const shown = access === "free" ? "read" : access;
    return { access: shown, storage: storage.state, storedRevision, text, canUndo, canRedo };
  }

  startMove() {
    this.#before = this.view()?.storage;
    this.#shown = [];
    this.#reads = this.#gate.endedReads();
  }

  /** The states that the tab showed during the move and that the model does not have. */
  unexpected(allowed: readonly (string | undefined)[]) {
    return this.#shown.filter((shown) => shown !== this.#before && !allowed.includes(shown));
  }

  crash() {
    this.#frame.remove();
  }

  async perform(action: string, entry: number): Promise<unknown> {
    const gate = this.#gate;
    switch (action) {
      case "Begin":
        return until("a transaction", () => gate.heldTransaction());
      case "Commit":
        return agree("Commit", await gate.heldTransaction()?.commit(), "durable");
      case "Fail":
        agree("Fail", await gate.heldTransaction()?.refuse(), "aborted");
        // A refusal of the opening time shows nothing, so the next edit must not overtake it.
        return gate.untilIdle();
      case "Ack":
        return gate.heldTransaction()?.acknowledge();
      case "Follow":
        await until("news", () => gate.deliverNews());
        return until("a read", () => gate.endedReads() > this.#reads);
      case "Hear":
      case "Release":
      case "Grant":
      case "Own":
        return undefined;
      case "End":
        return this.#closing;
      default:
        return this.#act(await this.#session, action, entry);
    }
  }

  #act(session: Session, action: string, entry: number) {
    const end = session.text().length;
    switch (action) {
      case "EditInGroup":
        return session.insert(end, `${entry};`, "group");
      case "EditBig":
        return session.insert(end, `${BIG}${entry};`);
      case "Undo":
        return session.undo();
      case "Redo":
        return session.redo();
      case "Ask":
        this.answer = session.takeOver();
        return undefined;
      case "Close":
        this.#closing = session.close();
        return undefined;
      default:
        throw new Error(`Unknown action ${action}`);
    }
  }
}

function describe({ first, prompt }: Move<JournalStep>, index: number) {
  const steps = [first, ...prompt].map(({ action, name }) => `${action}(${name})`);
  return `move ${index} ${steps.join(" ")}`;
}

async function checkAnswers(
  at: string,
  { first, prompt, last }: Move<JournalStep>,
  waiting: readonly string[],
  tabs: ReadonlyMap<string, JournalTab>,
) {
  for (const name of waiting.filter((other) => !last.waiting.includes(other))) {
    if (first.action === "Crash" && first.name === name) continue;
    const granted = prompt.some((step) => step.action === "Own" && step.name === name);
    const answer = await ended(at, tabs.get(name)?.answer ?? Promise.resolve(undefined));
    const refusal = first.action === "Close" ? "TakeOverRefused:closed" : "TakeOverRefused:quota";
    agree(`${at}: answer to ${name}`, answer, granted ? "ok" : refusal);
  }
}

export async function replayJournal(moves: readonly Move<JournalStep>[]) {
  // An untouched new file is not stored, and a file with a known name opens the earlier document.
  const created = await rdlit.open(new File([], `${crypto.randomUUID()}.rdl`));
  const { id } = created.view();
  await created.close();
  const tabs = new Map<string, JournalTab>();

  async function perform({ action, name, entry }: JournalStep) {
    if (action === "Fill" || action === "Free") return;
    if (action === "Open") {
      tabs.get(name)?.crash();
      tabs.set(name, await JournalTab.open(id));
    } else if (action === "Crash") {
      tabs.get(name)?.crash();
      tabs.delete(name);
    } else await tabs.get(name)?.perform(action, entry);
  }

  let waiting: readonly string[] = [];
  for (const [index, move] of moves.entries()) {
    const at = describe(move, index);
    const steps = [move.first, ...move.prompt];
    for (const tab of tabs.values()) tab.startMove();
    for (const step of steps) await ended(at, perform(step));
    for (const name of ["a", "b"] as const) {
      const tab = tabs.get(name);
      const wanted = move.last.expected[name];
      const reached = () => JSON.stringify(tab?.view()) === JSON.stringify(wanted);
      await until(at, reached).catch(() => agree(at, tab?.view(), wanted));
      const allowed = steps.map((step) => step.expected[name]?.storage);
      agree(`${at}: states of ${name}`, tab?.unexpected(allowed) ?? [], []);
    }
    await checkAnswers(at, move, waiting, tabs);
    ({ waiting } = move.last);
  }
  for (const tab of tabs.values()) tab.crash();
}

const HELD_AT = { ready: "opening", written: "closed" } as const;

/** Replaces the whole text. The large way makes a new snapshot, which removes unused pages. */
function rewrite(session: Session, text: string, large: boolean) {
  const all = { from: 0, to: session.text().length };
  session.edit(
    large
      ? [
          { ...all, insert: BIG },
          { from: 0, to: BIG.length, insert: text },
        ]
      : [{ ...all, insert: text }],
  );
}

/** The other document, which has file 2 at first. */
async function openRival(name: string) {
  const first = await rdlit.open(await rdlit.fileOnDisk(name));
  await first.close();
  const { id } = first.view();
  let session: Session | undefined;
  return {
    open: async () => {
      session = await rdlit.open(id);
    },
    close: async () => {
      await session?.close();
      while (await rdlit.gate.isMarked(id));
    },
  };
}

function shownBy(session: Session, nameOf: (file: number) => string, files: readonly string[]) {
  const { edited, conflict, name, savesTo } = session.view();
  const known = [1, 2].find((number) => nameOf(number) === name);
  const file = savesTo === "file" ? known : 0;
  const theirs = conflict?.theirs ?? "none";
  return { text: session.text(), base: session.base(), edited, conflict: theirs, file, files };
}

async function saveCopy(session: Session) {
  return { outcome: await session.saveCopy(), conflict: undefined };
}

/** The user settles the conflict that the document shows, or gives up the edits. */
async function settle(session: Session, { action, expected }: DiskStep) {
  const all = { from: 0, to: session.text().length, insert: expected.text };
  const outcome = await session.resolve(
    action === "KeepMine" ? [] : [all],
    action === "Discard" ? undefined : session.view().conflict,
  );
  agree(action, outcome, "ok");
  await session.flush();
}

async function filesOf(handles: readonly FileSystemFileHandle[]) {
  const bytes = await Promise.all(handles.map((handle) => rdlit.bytesOf(handle)));
  return bytes.map((held) => new TextDecoder().decode(held));
}

/** A document that lost its file has no name of one, and opens by its ID. */
async function openDiskTab(name: string | undefined, id?: DocumentId) {
  const { frame, inside } = await openFrame();
  inside.gate.holdFileWrites();
  inside.gate.watchWork();
  // A handle belongs to the frame that made it.
  const source = name === undefined && id ? id : await inside.fileOnDisk(name ?? "");
  const session = await inside.open(source);
  if (id) agree("the document of the file", session.view().id, id);
  return { frame, inside, gate: inside.gate, session };
}

export async function replayDisk(moves: readonly Move<DiskStep>[]) {
  const run = crypto.randomUUID();
  const nameOf = (file: number) => `${run}-${file}.rdl`;
  const handles = [
    await rdlit.fileOnDisk(nameOf(1), "T0"),
    await rdlit.fileOnDisk(nameOf(2), "T1"),
  ];
  const rival = await openRival(nameOf(2));

  let tab = await openDiskTab(nameOf(1));
  const { id } = tab.session.view();
  let saving:
    | Promise<Pick<Awaited<ReturnType<Session["save"]>>, "outcome" | "conflict">>
    | undefined;

  async function writeOutside(file: number, text: string) {
    await new Promise((resolve) => setTimeout(resolve, LONGER_THAN_A_TIMESTAMP));
    return rdlit.writeOutside(await rdlit.fileOnDisk(nameOf(file)), text);
  }

  async function perform(step: DiskStep, stores: boolean) {
    const { action, file, newest, expected } = step;
    const { frame, inside, gate, session } = tab;
    switch (action) {
      case "Edit":
      case "EditLarge":
        rewrite(session, newest, action === "EditLarge");
        return stores ? session.flush() : undefined;
      case "Fill":
        return gate.loseStorage(true);
      case "Free":
        gate.loseStorage(false);
        return stores ? agree("storage is back", await session.flush(), "ok") : undefined;
      case "RivalOpens":
        return rival.open();
      case "RivalCloses":
        return rival.close();
      case "External":
        return writeOutside(file, newest);
      case "Repeat":
        return writeOutside(file, expected.text);
      case "Save":
        saving = session.save();
        return undefined;
      case "Choose":
      case "Copy":
        // The real dialog empties the file too.
        await writeOutside(file, "");
        gate.chooseInDialog(await inside.fileOnDisk(nameOf(file)));
        saving = action === "Copy" ? saveCopy(session) : session.save("elsewhere");
        return undefined;
      case "Return":
        return session.look();
      case "KeepMine":
      case "TakeTheirs":
      case "Discard":
        return settle(session, step);
      case "Replace":
      case "Record":
        return gate.heldFileStep()?.go();
      case "Refuse":
        return gate.heldFileStep()?.fail();
      case "Reopen":
        frame.remove();
        saving = undefined;
        tab = await openDiskTab(expected.file === 0 ? undefined : nameOf(expected.file), id);
        return undefined;
      default:
        throw new Error(`Unknown action ${action}`);
    }
  }

  async function checkSave(at: string, { at: stop, outcome }: DiskStep) {
    if (stop === "ready" || stop === "written") {
      await until(at, () => tab.gate.heldFileStep()?.at === HELD_AT[stop]);
    } else if (saving) {
      const saved = await ended(at, saving);
      saving = undefined;
      const { conflict } = saved;
      agree(at, conflict ? `Conflict ${conflict.theirs}` : saved.outcome, outcome);
      await tab.session.flush();
    }
  }

  for (const [index, { first, prompt, last }] of moves.entries()) {
    const at = `move ${index} ${first.action}`;
    const stores = prompt.some(({ action }) => action === "Flush");
    await ended(at, perform(first, stores));
    await checkSave(at, last);
    const { session } = tab;
    const files = await filesOf(handles);
    const wanted = JSON.stringify(last.expected);
    await until(at, () => JSON.stringify(shownBy(session, nameOf, files)) === wanted).catch(() =>
      agree(at, shownBy(session, nameOf, files), last.expected),
    );
    // A look at the disk ends after the step, and can change what storage has to hold.
    if (prompt.some(({ action }) => action === "Look")) {
      await tab.gate.untilIdle();
      await session.flush();
    }
  }
  tab.frame.remove();
  await rival.close();
}
