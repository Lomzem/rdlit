import { Effect } from "effect";
import type { CommittedBase, Repository, Version } from "#features/base";
import type { Base } from "#features/compile";

/** In the order of the list. */
export const KINDS = ["saved", "head", "branch", "tag", "commit", "file", "paste"] as const;
export type Kind = (typeof KINDS)[number];

/** An older text that the user can compare with. */
export interface Older {
  readonly kind: Kind;
  /** `HEAD`, `release/1.8`, or the start of a commit. */
  readonly name: string;
  /** The commit, or the name of the file. */
  readonly detail: string;
  readonly base: Base;
  /** For a version of the repository. */
  readonly committed?: CommittedBase;
}

/** The first digits, as Git shows them. */
export function shortId(id: string) {
  return id.slice(0, 7);
}

/** `release/1.8` for `refs/heads/release/1.8`. */
export function shortRef(ref: string) {
  return ref.replace(/^refs\/(?:heads|remotes|tags)\//u, "");
}

export function readOlder(repository: Repository, kind: Kind, name: string, version: Version) {
  return Effect.map(repository.read(version), (committed): Older => {
    const { commit, conversions, text } = committed;
    const detail = [shortId(commit.id), ...conversions].join(" · ");
    return { kind, name, detail, base: { name, text }, committed };
  });
}
