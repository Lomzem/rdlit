import type {
  FileError,
  FileReason,
  StorageReason,
  TakeOverRefused,
  View,
} from "#features/documents";

export type Act =
  | "retry"
  | "take-over"
  | "compare"
  | "reload"
  | "copy"
  | "discard"
  | "keep"
  | "read"
  | "elsewhere";

/**
 * One line at the bottom of the page: what is the case, and what the user can do. The user can close
 * one that is only an answer.
 */
export interface Fact {
  readonly parts: readonly string[];
  readonly time?: Date;
  readonly isBad?: boolean;
  readonly isWaiting?: boolean;
  /** Ends the work that the user waits for. */
  readonly stop?: () => void;
  readonly acts: readonly Act[];
}

export type Cause = Pick<FileError, "reason" | "emptied"> | "in-use";

/** What came of the last thing that the user did. */
export type Attempt =
  | { readonly is: "none" | "copied" }
  | { readonly is: "saving"; readonly isSlow: boolean }
  | { readonly is: "refused"; readonly cause: Cause }
  /** What came of another command. */
  | { readonly is: "told"; readonly fact: Fact };

export type TakeOver = "none" | "asking" | TakeOverRefused["reason"];

export interface Situation {
  readonly view: Pick<
    View,
    "name" | "access" | "storage" | "edited" | "changed" | "conflict" | "unread"
  >;
  readonly takeOver: TakeOver;
  readonly isRecovered: boolean;
  readonly hasBase: boolean;
  /** Whether the first read of the file takes long. */
  readonly isSlow: boolean;
}

const IN_USE = "Open in another tab";

const FILE: Readonly<Record<FileReason, string>> = {
  "not-utf8": "Not UTF-8",
  "not-encodable": "Broken character",
  denied: "Browser permission",
  "read-only": "File is read-only",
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

/** Why a file or a stored document does not open. */
export type Reason = FileReason | StorageReason | "removed";
const REASONS: Readonly<Record<Reason, string>> = { ...FILE, ...STORAGE, removed: "Removed" };

const TAKE_OVER: Readonly<Record<Exclude<TakeOver, "none" | "asking">, string>> = {
  ...STORAGE,
  "no-answer": "Other tab does not answer",
  closed: IN_USE,
};

function refusal(cause: Cause): Fact {
  const acts: readonly Act[] = ["retry", "copy"];
  if (cause === "in-use") return { parts: ["Save refused", IN_USE], isBad: true, acts };
  // Without an answer of the disk, nobody refused the save, and it can still end.
  const lead = cause.reason === "no-answer" ? "Not saved" : "Save refused";
  const parts = [cause.emptied ? "File is empty now" : lead, FILE[cause.reason]];
  return { parts, isBad: true, acts };
}

/** Whether a strip gives this reason already. */
export function tells(fact: Fact | undefined, { reason, emptied }: Cause & object) {
  return emptied !== true && fact?.parts.includes(FILE[reason]) === true;
}

/** The answer to the last thing that the user did. It stands beside `factOf` and hides none. */
export function answerOf(attempt: Attempt, name: string): Fact | undefined {
  if (attempt.is === "refused") return refusal(attempt.cause);
  if (attempt.is === "told") return attempt.fact;
  if (attempt.is === "copied") return { parts: ["Copy saved", IN_USE], acts: [] };
  return attempt.is === "saving" && attempt.isSlow ? waitingFact("Saving", name) : undefined;
}

export function waitingFact(
  what: "Saving" | "Opening" | "Reading" | "Exporting" | "Formatting",
  name: string,
  stop?: () => void,
): Fact {
  return { parts: [`${what} ${name}…`], isWaiting: true, acts: [], ...(stop && { stop }) };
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

function goneFact({ view }: Situation): Fact | undefined {
  if (view.unread !== "missing") return undefined;
  return { parts: [FILE.missing], isBad: true, acts: ["elsewhere"] };
}

/** The text can be older than the file. */
function staleFact({ view: { name, unread }, isSlow }: Situation): Fact | undefined {
  if (unread === undefined) return undefined;
  if (unread === "reading") return isSlow ? waitingFact("Reading", name) : undefined;
  return { parts: ["File not read", FILE[unread]], acts: ["read"] };
}

/** What the user needs to know first about the open file, the most important fact first. */
export function factOf(situation: Situation): Fact | undefined {
  return (
    readerFact(situation) ??
    conflictFact(situation) ??
    storageFact(situation) ??
    goneFact(situation) ??
    recoveredFact(situation) ??
    staleFact(situation)
  );
}

/** Without a name if the user did not choose a file yet. */
export function unreadFact(name: string, reason: Reason): Fact {
  return { parts: name ? [name, REASONS[reason]] : [REASONS[reason]], isBad: true, acts: [] };
}

/** `14:02`, with the day if it is not today. */
export function timeOf(date: Date, now = new Date()) {
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return time;
  const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${day} ${time}`;
}
