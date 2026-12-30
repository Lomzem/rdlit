import { Effect, Fiber, Result } from "effect";
import type { FileError, Document, Editable } from "#features/documents";
import { exportMap, NotExported, type Format } from "#features/export";
import { waitingFact, type FileWork } from "#features/files";
import { startFormatting, type Formatting, type NotFormatted } from "#features/format";
import { download } from "#lib/download.ts";
import { endOf } from "#lib/end-of.ts";
import { SLOW } from "#lib/slow.ts";

/** The formatter needs some part to show, also without a register. */
const FIRST_PART = 2_000;

const NOT_FORMATTED: Readonly<Record<NotFormatted["reason"], string>> = {
  syntax: "Syntax error",
  unsafe: "Meaning would change",
  timeout: "Took too long",
  unavailable: "Formatter unavailable",
};

interface Host {
  readonly document: Editable;
  readonly files: FileWork;
  readonly download: Document["download"];
  /** The declaration of the selected register, or of the first one, in the current text. */
  readonly registerInText: () => { readonly from: number; readonly to: number } | undefined;
  /** Closes what has the place of the map, because the new layout stands on the map. */
  readonly showMap: () => void;
}

interface Running {
  readonly what: "Formatting" | "Exporting";
  readonly stop: () => void;
}

/** The commands of the menu that do not belong to the file or the map: Format, Export and Keys. */
export class Tools {
  readonly #host: Host;
  isShowingCommands = $state(false);
  isShowingKeys = $state(false);
  formatting = $state.raw<Formatting>();
  /** One at a time, because the strip tells about one. */
  #running = $state.raw<Running>();

  constructor(host: Host) {
    this.#host = host;
    host.document.subscribe(({ changes }) => {
      if (changes.length > 0) this.endFormat();
    });
  }

  /** A layout is about one text, so an edit ends it too. */
  endFormat() {
    this.#closeFormatting();
    if (this.#running?.what === "Formatting") this.#running.stop();
  }

  get isBusy() {
    return this.#running !== undefined;
  }

  toggleCommands() {
    this.isShowingCommands = !this.isShowingCommands;
  }

  toggleKeys() {
    this.isShowingKeys = !this.isShowingKeys;
  }

  #closeFormatting() {
    this.formatting?.stop();
    this.formatting = undefined;
  }

  /** Closes the last one that opened. Returns whether there was one. */
  close() {
    if (this.isShowingKeys) this.isShowingKeys = false;
    else if (this.formatting) this.#closeFormatting();
    else if (this.#running) this.#running.stop();
    else return false;
    return true;
  }

  /** Tells that the command works if it takes long. Gives nothing if the user stopped it. */
  async #run<A, E>(what: Running["what"], name: string, command: Effect.Effect<A, E>) {
    const { files } = this.#host;
    files.closeAnswer();
    const work = Effect.runFork(Effect.result(command));
    let isStopped = false;
    const stop = () => {
      isStopped = true;
      Effect.runFork(Fiber.interrupt(work));
    };
    const waiting = waitingFact(what, name, stop);
    const slow = setTimeout(() => files.tell(waiting), SLOW);
    this.#running = { what, stop };
    const done = await endOf(work);
    clearTimeout(slow);
    if (files.answer === waiting) files.closeAnswer();
    this.#running = undefined;
    return isStopped ? undefined : done;
  }

  async format() {
    const { document, files, registerInText } = this.#host;
    if (document.view().access !== "write") {
      files.refuse();
      return;
    }
    if (!(await files.settleDraft()) || this.isBusy || this.formatting) return;
    const part = registerInText() ?? { from: 0, to: Math.min(FIRST_PART, document.length()) };
    const work = startFormatting(document.text(), part);
    const started = await this.#run("Formatting", document.view().name, work);
    if (!started) return;
    if (Result.isFailure(started)) this.#refuseFormat(started.failure);
    else {
      this.isShowingKeys = false;
      files.closeComparison();
      this.#host.showMap();
      this.formatting = started.success;
    }
  }

  #refuse(...parts: readonly string[]) {
    this.#host.files.tell({ parts, isBad: true, acts: [] });
  }

  #refuseFormat({ reason }: NotFormatted) {
    this.#refuse("Not formatted", NOT_FORMATTED[reason]);
  }

  async applyFormat() {
    const { formatting } = this;
    const changes = await formatting?.take();
    // The user closed it, or went on with the text.
    if (!changes || this.formatting !== formatting) return;
    this.#closeFormatting();
    if (Result.isFailure(changes)) this.#refuseFormat(changes.failure);
    else if (changes.success.length > 0) this.#host.document.edit(changes.success);
  }

  /** Downloads the text, or the map that belongs to it. The file on disk and the edits stay. */
  async export(format: "rdl" | Format) {
    const { document, files } = this.#host;
    if (!(await files.settleDraft()) || this.isBusy) return;
    const name = document.view().name.replace(/\.rdl$/u, "");
    const work: Effect.Effect<void, FileError | NotExported> =
      format === "rdl"
        ? this.#host.download
        : Effect.map(exportMap(document.text(), format), (file) =>
            download(file, `${name}.${format}`),
          );
    const done = await this.#run("Exporting", `${name}.${format}`, work);
    if (!done || Result.isSuccess(done)) return;
    const { failure } = done;
    this.#refuse(
      "Not exported",
      failure instanceof NotExported ? failure.reason : "Broken character",
    );
  }
}
