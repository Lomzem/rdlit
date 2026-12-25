import type {
  FileError,
  FileReason,
  StorageReason,
  TakeOverRefused,
  View,
} from "#features/documents";

export type Act = "retry" | "take-over" | "compare" | "reload" | "copy" | "discard" | "keep";

/** One line at the bottom of the page: what is the case, and what the user can do. */
export interface Fact {
  readonly parts: readonly string[];
  readonly time?: Date;
  readonly isBad?: boolean;
  readonly isWaiting?: boolean;
  readonly acts: readonly Act[];
}

export type Attempt =
  | { readonly is: "none" | "copied" }
  | { readonly is: "saving"; readonly isSlow: boolean }
  | { readonly is: "refused"; readonly cause: Pick<FileError, "reason" | "emptied"> | "in-use" };

export type TakeOver = "none" | "asking" | TakeOverRefused["reason"];

export interface Situation {
  readonly view: Pick<View, "name" | "access" | "storage" | "edited" | "changed" | "conflict">;
  readonly attempt: Attempt;
  readonly takeOver: TakeOver;
  readonly isRecovered: boolean;
  readonly hasBase: boolean;
}

const IN_USE = "Open in another tab";

const FILE: Readonly<Record<FileReason, string>> = {
  "read-only": "File is read-only",
  "not-utf8": "Not UTF-8",
  "not-encodable": "Broken character",
  denied: "Browser permission",
  missing: "File not found",
  "no-answer": "Disk does not answer",
  changed: "Changed on disk",
  failed: "Disk error",
};

const STORAGE: Readonly<Record<StorageReason, string>> = {
  quota: "Browser storage full",
  blocked: "Browser storage blocked",
  gone: "Browser storage unavailable",
  damaged: "Browser storage damaged",
};

const TAKE_OVER: Readonly<Record<Exclude<TakeOver, "none" | "asking">, string>> = {
  ...STORAGE,
  "no-answer": "Other tab does not answer",
  closed: IN_USE,
};

function refusal(cause: (Attempt & { readonly is: "refused" })["cause"]): Fact {
  const acts: readonly Act[] = ["retry", "copy"];
  if (cause === "in-use") return { parts: ["Save refused", IN_USE], isBad: true, acts };
  // Without an answer of the disk, nobody refused the save, and it can still end.
  const lead = cause.reason === "no-answer" ? "Not saved" : "Save refused";
  const parts = [cause.emptied ? "File is empty now" : lead, FILE[cause.reason]];
  return { parts, isBad: true, acts };
}

function savingFact({ attempt, view }: Situation): Fact | undefined {
  if (attempt.is === "saving" && attempt.isSlow) {
    return { parts: [`Saving ${view.name}…`], isWaiting: true, acts: [] };
  }
  if (attempt.is === "refused") return refusal(attempt.cause);
  return attempt.is === "copied" ? { parts: ["Copy saved", IN_USE], acts: [] } : undefined;
}

function readerFact({ view, takeOver }: Situation): Fact | undefined {
  if (view.access === "write") return undefined;
  const isRefused = takeOver !== "none" && takeOver !== "asking";
  const stale = view.storage.state === "stale" ? STORAGE[view.storage.reason] : IN_USE;
  return {
    parts: ["Read only", isRefused ? TAKE_OVER[takeOver] : stale],
    isWaiting: takeOver === "asking",
    acts: ["take-over", "copy"],
  };
}

/** Only edits that exist nowhere else need the user. */
function storageFact({ view }: Situation): Fact | undefined {
  if (!view.edited || view.storage.state !== "unsaved") return undefined;
  return { parts: [STORAGE[view.storage.reason]], isBad: true, acts: ["copy"] };
}

function recoveredFact({ view, isRecovered, hasBase }: Situation): Fact | undefined {
  if (!isRecovered || !view.edited) return undefined;
  return {
    parts: ["Recovered", view.name],
    ...(view.changed && { time: view.changed }),
    acts: hasBase ? ["keep", "compare", "discard"] : ["keep"],
  };
}

function conflictFact({ view: { conflict } }: Situation): Fact | undefined {
  if (!conflict) return undefined;
  const acts: readonly Act[] = ["compare", "reload", "copy"];
  return { parts: ["Changed on disk"], time: conflict.modified, acts };
}

/** What the user needs to know first about the file. */
export function factOf(situation: Situation): Fact | undefined {
  return (
    savingFact(situation) ??
    conflictFact(situation) ??
    readerFact(situation) ??
    recoveredFact(situation) ??
    storageFact(situation)
  );
}

export function unreadFact(name: string, reason: FileReason): Fact {
  return { parts: [name, FILE[reason]], isBad: true, acts: [] };
}

/** `14:02`, with the day if it is not today. */
export function timeOf(date: Date, now = new Date()) {
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return time;
  const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${day} ${time}`;
}
