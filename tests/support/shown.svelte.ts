import type { Declaration, Sheet } from "#features/compile";

/** What the page shows. The boxes follow it as in the app, where it is a state too. */
export class Shown {
  sheet = $state.raw<Sheet>();
  selected = $state.raw<Declaration>();
  chosen = $state.raw<readonly number[]>([]);
}
