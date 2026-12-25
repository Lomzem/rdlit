import { Effect, Result } from "effect";
import type { FileError, Document, Editable } from "#features/documents";
import { exportMap, NotExported, type Format } from "#features/export";
import { waitingFact, type FileWork } from "#features/files";
import { startFormatting, type Formatting, type NotFormatted } from "#features/format";
import { download } from "#lib/download.ts";

/** Work that ends sooner shows nothing. */
const SLOW = 250;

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
}

/** The commands of the menu that do not belong to the file or the map: Format, Export and Keys. */
export class Tools {
  readonly #host: Host;
  isShowingKeys = $state(false);
  formatting = $state.raw<Formatting>();

  constructor(host: Host) {
    this.#host = host;
    host.document.subscribe(({ changes }) => {
      // It is about the text from before.
      if (changes.length > 0) this.formatting = undefined;
    });
  }

  toggleKeys() {
    this.isShowingKeys = !this.isShowingKeys;
  }

  /** Closes the last one that opened. Returns whether there was one. */
  close() {
    if (this.isShowingKeys) this.isShowingKeys = false;
    else if (this.formatting) this.formatting = undefined;
    else return false;
    return true;
  }

  async format() {
    const { document, files, registerInText } = this.#host;
    if (document.view().access !== "write") {
      files.refuse();
      return;
    }
    if (!(await files.settleDraft())) return;
    files.closeAnswer();
    const { revision } = document.view();
    const part = registerInText() ?? { from: 0, to: Math.min(FIRST_PART, document.length()) };
    const started = await Effect.runPromise(Effect.result(startFormatting(document.text(), part)));
    if (document.view().revision !== revision) await this.format();
    else if (Result.isFailure(started)) this.#refuseFormat(started.failure);
    else {
      this.isShowingKeys = false;
      files.closeComparison();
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
    if (!formatting) return;
    const changes = await Effect.runPromise(Effect.result(formatting.changes));
    // The user closed it, or went on with the text.
    if (this.formatting !== formatting) return;
    this.formatting = undefined;
    if (Result.isFailure(changes)) this.#refuseFormat(changes.failure);
    else if (changes.success.length > 0) this.#host.document.edit(changes.success);
  }

  /** Downloads the text, or the map that belongs to it. The file on disk and the edits stay. */
  async export(format: "rdl" | Format) {
    const { document, files } = this.#host;
    if (!(await files.settleDraft())) return;
    const name = document.view().name.replace(/\.rdl$/u, "");
    const work: Effect.Effect<void, FileError | NotExported> =
      format === "rdl"
        ? this.#host.download
        : Effect.map(exportMap(document.text(), format), (file) =>
            download(file, `${name}.${format}`),
          );
    const waiting = waitingFact("Exporting", `${name}.${format}`);
    files.closeAnswer();
    const slow = setTimeout(() => files.tell(waiting), SLOW);
    const done = await Effect.runPromise(Effect.result(work));
    clearTimeout(slow);
    if (files.answer === waiting) files.closeAnswer();
    if (Result.isSuccess(done)) return;
    const { failure } = done;
    this.#refuse(
      "Not exported",
      failure instanceof NotExported ? failure.reason : "Broken character",
    );
  }
}
