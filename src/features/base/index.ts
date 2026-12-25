export { Cancelled, NoBase, type Reason } from "./errors.ts";
export { fromFile, fromPaste, type Base, type Conversion, type LineEnds } from "./text.ts";
export type { Commit, Version, Versions } from "./protocol.ts";
export {
  canChooseRepository,
  chooseRepository,
  HEAD,
  knownRepository,
  type CommittedBase,
  type HistoryPart,
  type Repository,
} from "./repository.ts";
