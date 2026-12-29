import { UNREAD, type Compiled, type Declaration, type Sheet } from "#features/compile";

/** What the page shows. The boxes follow it as in the app, where it is a state too. */
export class Shown {
  sheet = $state.raw<Sheet>();
  compiled = $state.raw<Compiled>(UNREAD);
  selected = $state.raw<Declaration>();
  chosen = $state.raw<readonly number[]>([]);
  open = $state(true);
  source = $state<"closed" | "below" | "beside">("closed");
  enumsReady = $state.raw<Declaration>();
}
