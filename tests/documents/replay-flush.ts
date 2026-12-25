import type { DocumentId } from "#features/documents";
import type { Session } from "./harness.ts";
import type { FlushStep, Move } from "./moves.ts";
import { agree, ended, openFrame, until } from "./replay.ts";

const SAVED = { written: "written", readonly: "ReadOnly", inuse: "InUse", none: "" };

/** "I" am the tab whose steps the gate holds, and "it" is the other one. */
class FlushReplay {
  readonly #names: readonly string[];
  readonly #mine: Awaited<ReturnType<typeof openFrame>>;
  readonly #theirs: Awaited<ReturnType<typeof openFrame>>;
  readonly #ids: (DocumentId | undefined)[] = [];
  #me: Session | undefined;
  #it: Session | undefined;
  #answer: (() => void) | undefined;
  #saving: ReturnType<Session["save"]> | undefined;
  #flushing: Promise<string> | undefined;
  #taking: Promise<string> | undefined;
  #takingMine: Promise<string> | undefined;

  private constructor(
    names: readonly string[],
    mine: Awaited<ReturnType<typeof openFrame>>,
    theirs: Awaited<ReturnType<typeof openFrame>>,
  ) {
    this.#names = names;
    this.#mine = mine;
    this.#theirs = theirs;
  }

  static async start(first: FlushStep) {
    const run = crypto.randomUUID();
    const names = [`${run}-1.rdl`, `${run}-2.rdl`];
    for (const name of names) await rdlit.fileOnDisk(name, "disk");
    const replay = new FlushReplay(names, await openFrame(), await openFrame());
    await replay.#prepare(first);
    return replay;
  }

  async #prepare({ mode, it, rows }: FlushStep) {
    const { inside } = this.#mine;
    inside.gate.watchWork();
    inside.gate.holdRetries();
    const [mine, other] = rows || [];
    if (other?.file) {
      await this.#openOther(other.file);
      if (!it) await this.#closeOther();
    }
    if (mode === "opening") {
      inside.gate.holdTransactions();
      void this.#openMine();
      return;
    }
    inside.gate.loseStorage(mine?.revision === -1);
    const session = await this.#openMine();
    if (mine?.revision === 1) {
      session.insert(0, "m");
      await session.flush();
    }
    inside.gate.holdTransactions();
  }

  async #openMine() {
    const { inside } = this.#mine;
    inside.gate.holdFileWrites();
    const session = await inside.open(await inside.fileOnDisk(this.#nameOf(1)));
    this.#me = session;
    this.#ids[0] = session.view().id;
    return session;
  }

  #nameOf(file: number) {
    return this.#names[file - 1] ?? "";
  }

  async #openOther(file: number) {
    const { inside } = this.#theirs;
    this.#it = await inside.open(await inside.fileOnDisk(this.#nameOf(file)));
    const { id, revision } = this.#it.view();
    if (id === this.#ids[0] || revision > 0) return;
    this.#ids[1] = id;
    this.#it.insert(0, "o");
    await this.#it.flush();
  }

  async #closeOther() {
    await this.#it?.close();
    this.#it = undefined;
  }

  async perform(action: string): Promise<unknown> {
    const { gate } = this.#mine.inside;
    const me = this.#me;
    switch (action) {
      case "Edit":
        return me?.insert(0, "m");
      case "Commit":
        return gate.heldTransaction()?.commit();
      case "Refuse":
        return gate.heldTransaction()?.refuse();
      case "Ack":
        return gate.heldTransaction()?.acknowledge();
      case "SaveOwn":
      case "SaveElsewhere":
        return this.#save(action === "SaveOwn" ? undefined : "elsewhere");
      case "Answer":
        return this.#answer?.();
      case "Replace":
        gate.heldFileStep()?.go();
        return (await gate.fileStepAt("closed")).go();
      case "FlushStarts":
        this.#flushing = me?.flush();
        return undefined;
      case "ITake":
        this.#takingMine = me?.takeOver();
        return undefined;
      case "Close":
        void me?.close();
        return undefined;
      default:
        return this.#performOther(action);
    }
  }

  async #save(choice: "elsewhere" | undefined) {
    const { inside } = this.#mine;
    if (choice) this.#answer = inside.gate.holdDialog(await inside.fileOnDisk(this.#nameOf(2)));
    else this.#answer = inside.gate.holdPermission().release;
    this.#saving = this.#me?.save(choice);
  }

  async #performOther(action: string) {
    const { inside } = this.#theirs;
    const { gate } = this.#mine.inside;
    switch (action) {
      case "ItOpensFile":
        return this.#openOther(1);
      case "ItOpensKnown":
        this.#it = this.#ids[1] && (await inside.open(this.#ids[1]));
        return undefined;
      case "ItCloses":
        return this.#closeOther();
      case "ItAsks": {
        const heard = gate.hearQuestion(this.#it?.view().id ?? "");
        this.#taking = this.#it?.takeOver();
        return Promise.race([heard, this.#taking]);
      }
      case "Fill":
        gate.loseStorage(true);
        return gate.heldTransaction()?.lose();
      case "Free":
        return gate.loseStorage(false);
      case "Warn":
        return rdlit.gate.warnOfUpgrade();
      case "Delete":
        return rdlit.gate.deleteStorage();
      default:
        throw new Error(`Unknown action ${action}`);
    }
  }

  #shown(session: Session | undefined) {
    if (!session) return undefined;
    const { access, id, revision, savesTo, name } = session.view();
    const file = savesTo === "file" ? this.#names.indexOf(name) + 1 : 0;
    const shown = access === "write" ? "write" : "read";
    return { access: shown, document: this.#ids.indexOf(id) + 1, revision, file };
  }

  #mineShown(wanted: FlushStep["me"]) {
    const shown = this.#shown(this.#me);
    const view = this.#me?.view();
    return {
      ...shown,
      ...("storedRevision" in wanted && { storedRevision: view?.storedRevision }),
      ...("isStored" in wanted && { isStored: view?.storage.state === "saved" }),
    };
  }

  async check(at: string, { prompt, first, last }: Move<FlushStep>) {
    const { gate } = this.#mine.inside;
    await gate.untilIdle();
    const steps = [first, ...prompt].map(({ action }) => action);
    const isRetrying =
      last.mode === "read" ||
      (last.mode === "write" &&
        !steps.includes("Hear") &&
        (steps.includes("Look") || steps.includes("Send")));
    await until(`${at}: a store`, () => {
      if (isRetrying && !gate.isStoring()) gate.retry();
      return Boolean(gate.heldTransaction()) || !last.isStoring;
    });
    await until(`${at}: a file write`, () => Boolean(gate.heldFileStep()) === last.isWriting);
    if (last.mode !== "opening") {
      const seen = () => JSON.stringify(this.#mineShown(last.me));
      const wanted = JSON.stringify(last.me);
      await until(at, () => seen() === wanted).catch(() => agree(`${at}: I`, seen(), wanted));
    }
    await gate.untilIdle();
    if (this.#flushing && last.flushed !== "waiting") {
      const flushed = await ended(`${at}: flush`, this.#flushing);
      agree(`${at}: flush`, flushed === "ok" ? "ok" : "failed", last.flushed);
      this.#flushing = undefined;
    }
    if (this.#saving && last.saved !== "none") {
      const { outcome } = await ended(`${at}: save`, this.#saving);
      agree(`${at}: save`, outcome, SAVED[last.saved]);
      this.#saving = undefined;
    }
    if (this.#takingMine && !last.takes) {
      const taken = await ended(`${at}: my takeOver`, this.#takingMine);
      agree(`${at}: my takeOver`, taken === "ok", last.me.access === "write");
      this.#takingMine = undefined;
    }
    if (this.#taking && !last.asks) {
      const taken = await ended(`${at}: takeOver`, this.#taking);
      const isTaken = steps.includes("ItOwns");
      if (last.it) agree(`${at}: takeOver`, taken === "ok", isTaken);
      this.#taking = undefined;
    }
    if (last.it && !last.isFollowing) {
      const seen = () => JSON.stringify(this.#shown(this.#it));
      const wanted = JSON.stringify(last.it);
      await until(at, () => seen() === wanted).catch(() => agree(`${at}: it`, seen(), wanted));
    }
    if (last.rows) await this.#checkRows(at, last.rows);
  }

  async #checkRows(at: string, wanted: Exclude<FlushStep["rows"], false>) {
    const rows = async () =>
      JSON.stringify(
        await Promise.all(
          [0, 1].map(async (index) => {
            const { revision, file } = await rdlit.gate.storedRow(this.#ids[index] ?? "");
            return { revision, file: this.#names.indexOf(file) + 1 };
          }),
        ),
      );
    const all = JSON.stringify(wanted);
    let seen = await rows();
    for (let look = 0; seen !== all && look < 200; look += 1) seen = await rows();
    agree(`${at}: rows`, seen, all);
  }

  end() {
    this.#mine.frame.remove();
    this.#theirs.frame.remove();
  }
}

export async function replayFlush(moves: readonly Move<FlushStep>[]) {
  const [start, ...others] = moves;
  if (!start) return;
  const replay = await FlushReplay.start(start.first);
  await replay.check("the start", start);
  for (const [index, move] of others.entries()) {
    const at = `move ${index + 1} ${move.first.action}`;
    await ended(at, replay.perform(move.first.action));
    await replay.check(at, move);
  }
  replay.end();
}
