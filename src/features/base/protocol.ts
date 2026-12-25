import { Schema } from "effect";
import { Reason } from "./errors.ts";
import { Conversion, LineEnds, Text } from "./text.ts";

/** The full hash of an object. */
export const ObjectId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)).pipe(
  Schema.brand("ObjectId"),
);
export type ObjectId = typeof ObjectId.Type;
export const isObjectId = Schema.is(ObjectId);

/** `HEAD` or a full name from `Versions`, or a commit by a hash of at least 4 digits. */
export const Version = Schema.Union([
  Schema.Struct({ ref: Schema.String }),
  Schema.Struct({ commit: Schema.String }),
]);
export type Version = typeof Version.Type;

/** The refs by their full names, for example `refs/heads/main`. */
export const Versions = Schema.Struct({
  /** The branch of `HEAD`, or undefined when `HEAD` is detached. */
  branch: Schema.UndefinedOr(Schema.String),
  branches: Schema.Array(Schema.String),
  remoteBranches: Schema.Array(Schema.String),
  tags: Schema.Array(Schema.String),
});
export type Versions = typeof Versions.Type;

export const Commit = Schema.Struct({
  id: ObjectId,
  message: Schema.String,
  /** When the commit was made, in milliseconds. */
  time: Schema.Number,
});
export type Commit = typeof Commit.Type;

export const Committed = Schema.Struct({
  ...Text.fields,
  lineEnds: LineEnds,
  conversions: Schema.Array(Conversion),
  replaced: Schema.Boolean,
  commit: Commit,
  /** The object that the version named: an annotated tag, or else the commit. */
  named: ObjectId,
});

/** A part of a history. The history goes on after it unless `ended`. */
export const Part = Schema.Struct({
  start: ObjectId,
  /** Changes with everything that decides which commits the history has. */
  key: Schema.String,
  commits: Schema.Array(Commit),
  ended: Schema.Boolean,
});

export const Request = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("read"), version: Version }),
  Schema.Struct({ kind: Schema.Literal("versions") }),
  Schema.Struct({
    kind: Schema.Literal("history"),
    version: Version,
    /** Goes on after this many commits of the history with this key. */
    after: Schema.UndefinedOr(Schema.Struct({ key: Schema.String, skip: Schema.Number })),
  }),
  Schema.Struct({ kind: Schema.Literal("resolve"), version: Version }),
]);
export type Request = typeof Request.Type;

export const Call = Schema.Struct({
  id: Schema.Number,
  request: Schema.Union([Request, Schema.Struct({ kind: Schema.Literal("cancel") })]),
});
export type Call = typeof Call.Type;

export const Reply = Schema.Struct({
  id: Schema.Number,
  result: Schema.Union([
    Schema.Struct({ value: Schema.Unknown }),
    Schema.Struct({ reason: Reason }),
  ]),
});
