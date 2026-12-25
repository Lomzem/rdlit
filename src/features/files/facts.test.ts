import { expect, test } from "bun:test";
import { Conflict, type FileError } from "#features/documents";
import { answerOf, factOf, timeOf, unreadFact, type Fact, type Situation } from "./facts.ts";

const conflict = new Conflict({ theirs: "", theirHash: "", modified: new Date(0) });

/** A file with edits and nothing to tell. */
const CALM: Situation["view"] = {
  name: "chip.rdl",
  access: "write",
  storage: { state: "saved" },
  edited: true,
  changed: undefined,
  conflict: undefined,
  unread: undefined,
};

function situation(
  view: Partial<Situation["view"]>,
  rest: Partial<Omit<Situation, "view">> = {},
): Situation {
  return {
    takeOver: "none",
    isRecovered: false,
    hasBase: true,
    isSlow: false,
    ...rest,
    view: { ...CALM, ...view },
  };
}

function sayOf(fact: Fact | undefined) {
  return fact && [fact.parts.join(" · "), ...fact.acts];
}

function told(...given: Parameters<typeof situation>) {
  return sayOf(factOf(situation(...given)));
}

function refusedFor(cause: Pick<FileError, "reason" | "emptied">) {
  return sayOf(answerOf({ is: "refused", cause }, "chip.rdl"))?.[0];
}

const full = { storage: { state: "unsaved", reason: "quota" } } as const;

test("a file without a problem tells nothing", () => {
  expect(told({})).toBeUndefined();
  expect(answerOf({ is: "saving", isSlow: false }, "chip.rdl")).toBeUndefined();
  expect(told({ unread: "reading" })).toBeUndefined();
  expect(told({ storage: { state: "saving" } })).toBeUndefined();
});

test("storage matters only for edits that exist nowhere else", () => {
  expect(told(full)).toEqual(["Browser storage full", "copy"]);
  expect(told({ ...full, edited: false })).toBeUndefined();
});

test("the most important fact comes first", () => {
  const recovers = { isRecovered: true };
  const all = { ...full, conflict, access: "read", unread: "missing" } as const;
  const order: Partial<Situation["view"]>[] = [
    all,
    { ...all, access: "write" },
    { ...all, access: "write", conflict: undefined },
    { unread: "missing" },
    { unread: "denied" },
  ];
  expect(order.map((view) => told(view, recovers)?.[0])).toEqual([
    "Read only · Open in another tab",
    "Changed on disk",
    "Browser storage full",
    "File not found",
    "Recovered · chip.rdl",
  ]);
});

test("a text that can be older than its file says so", () => {
  expect(told({ unread: "denied" })).toEqual(["File not read · Browser permission", "read"]);
  expect(told({ unread: "no-answer" })).toEqual(["File not read · Disk does not answer", "read"]);
  expect(told({ unread: "reading" }, { isSlow: true })).toEqual(["Reading chip.rdl…"]);
});

test("a file that did not open says why, with a name only if it has one", () => {
  expect(sayOf(unreadFact("a.rdl", "blocked"))).toEqual(["a.rdl · Browser storage blocked"]);
  expect(sayOf(unreadFact("", "denied"))).toEqual(["Browser permission"]);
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
