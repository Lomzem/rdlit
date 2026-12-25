import { expect, test } from "bun:test";
import { Pieces } from "./pieces.ts";

const MEGABYTE = 1024 * 1024;

test("a file loses nothing where a buffer is full, also inside a long character", async () => {
  const parts = ["a".repeat(MEGABYTE - 1), "€".repeat(MEGABYTE), "é☃".repeat(1000)];
  const long = "☃".repeat(3 * MEGABYTE);
  const texts = [...parts, ...parts, ...parts, long, ...parts, ...parts];
  const pieces = new Pieces();
  for (const [index, text] of texts.entries()) {
    if (index % 4 === 3) pieces.add(new TextEncoder().encode(text));
    else pieces.write(text);
  }
  expect(Bun.hash(await pieces.file("text/plain").text())).toBe(Bun.hash(texts.join("")));
});
