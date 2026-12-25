const SIZE = 8 * 1024 * 1024;
const encoder = new TextEncoder();

/** A large file while it grows. The browser takes over each piece, so nobody holds all of it. */
export class Pieces {
  readonly #pieces: Blob[] = [];
  readonly #buffer = new Uint8Array(SIZE);
  #length = 0;

  add(bytes: Uint8Array<ArrayBuffer>) {
    if (this.#length + bytes.length > SIZE) this.#flush();
    if (bytes.length > SIZE) {
      this.#pieces.push(new Blob([bytes]));
      return;
    }
    this.#buffer.set(bytes, this.#length);
    this.#length += bytes.length;
  }

  write(text: string) {
    // A UTF-16 unit takes at most three bytes.
    const most = text.length * 3;
    if (most > SIZE) {
      this.add(encoder.encode(text));
      return;
    }
    if (this.#length + most > SIZE) this.#flush();
    this.#length += encoder.encodeInto(text, this.#buffer.subarray(this.#length)).written;
  }

  #flush() {
    this.#pieces.push(new Blob([this.#buffer.subarray(0, this.#length)]));
    this.#length = 0;
  }

  file(type: string) {
    this.#flush();
    return new Blob(this.#pieces, { type });
  }
}
