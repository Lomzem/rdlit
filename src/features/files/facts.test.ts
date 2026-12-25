import { expect, test } from "bun:test";
import { Conflict, type FileError } from "#features/documents";
import { factOf, timeOf, type Situation } from "./facts.ts";

const conflict = new Conflict({ theirs: "", theirHash: "", modified: new Date(0) });

/** A file with edits and nothing to tell. */
const CALM: Situation["view"] = {
  name: "chip.rdl",
  access: "write",
  storage: { state: "saved" },
  edited: true,
  changed: undefined,
  conflict: undefined,
};

function situation(
  view: Partial<Situation["view"]>,
  rest: Partial<Omit<Situation, "view">> = {},
): Situation {
  return {
    attempt: { is: "none" },
    takeOver: "none",
    isRecovered: false,
    hasBase: true,
    ...rest,
    view: { ...CALM, ...view },
  };
}

function told(...given: Parameters<typeof situation>) {
  const fact = factOf(situation(...given));
  return fact && [fact.parts.join(" · "), ...fact.acts];
}

function refusedFor(cause: Pick<FileError, "reason" | "emptied">) {
  return told({}, { attempt: { is: "refused", cause } })?.[0];
}

const full = { storage: { state: "unsaved", reason: "quota" } } as const;

test("a file without a problem tells nothing", () => {
  expect(told({})).toBeUndefined();
  expect(told({}, { attempt: { is: "saving", isSlow: false } })).toBeUndefined();
  expect(told({ storage: { state: "saving" } })).toBeUndefined();
});

test("storage matters only for edits that exist nowhere else", () => {
  expect(told(full)).toEqual(["Browser storage full", "copy"]);
  expect(told({ ...full, edited: false })).toBeUndefined();
});

test("the most urgent fact comes first", () => {
  const all = { ...full, conflict, access: "read" } as const;
  const recovers = { isRecovered: true };
  const refused = { is: "refused", cause: { reason: "denied" } } as const;
  expect(told(all, { ...recovers, attempt: refused })?.[0]).toBe(
    "Save refused · Browser permission",
  );
  expect(told(all, recovers)?.[0]).toBe("Changed on disk");
  expect(told({ ...all, conflict: undefined }, recovers)?.[0]).toBe(
    "Read only · Open in another tab",
  );
  expect(told(full, recovers)?.[0]).toBe("Recovered · chip.rdl");
});

test("a save without an answer is not refused, and an emptied file says so", () => {
  expect(refusedFor({ reason: "no-answer" })).toBe("Not saved · Disk does not answer");
  expect(refusedFor({ reason: "failed", emptied: true })).toBe("File is empty now · Disk error");
});

test("a take-over tells why the other tab keeps the file", () => {
  expect(told({ access: "read" }, { takeOver: "no-answer" })).toEqual([
    "Read only · Other tab does not answer",
    "take-over",
    "copy",
  ]);
  expect(told({ access: "read" }, { takeOver: "quota" })?.[0]).toBe(
    "Read only · Browser storage full",
  );
});

test("edits without a version on disk have nothing to compare", () => {
  expect(told({}, { isRecovered: true, hasBase: false })).toEqual(["Recovered · chip.rdl", "keep"]);
});

test("a time of another day has its day", () => {
  const now = new Date(2026, 3, 5, 15, 0);
  expect(timeOf(new Date(2026, 3, 5, 14, 2), now)).toBe("14:02");
  expect(timeOf(new Date(2026, 3, 4, 14, 2), now)).toBe("4 Apr 14:02");
});
