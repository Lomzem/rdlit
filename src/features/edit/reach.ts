import type { ElementOf, Layout, Sheet } from "#features/compile";
import { addressText } from "./numbers.ts";

/** The places that a search can take: `least`, and then one after each `step`. */
interface Search {
  readonly address: bigint;
  /** The right place if the edit leaves everything around it where it is. */
  readonly direct: bigint;
  readonly least: bigint;
  readonly step: bigint;
}

/** The map after an edit, and the address that it gives. */
interface Landing {
  readonly layout: Layout;
  readonly address: bigint;
}

/**
 * The place that has a typed address after the edit, or a short reason if none has. The edit can
 * give the containers around it another address or size, so the place is not always the direct one.
 * A larger place has an address that is larger by at least the same distance.
 */
export function placeFor(
  sheet: Sheet,
  { address, direct, least, step }: Search,
  landingAt: (place: bigint) => Landing,
): bigint | string {
  let obstacle: string | undefined;
  /** How far each place is behind the typed address. The places are counted in steps. */
  const known = new Map<bigint, bigint>();
  const missAt = (count: bigint) => {
    const old = known.get(count);
    if (old !== undefined) return old;
    const landing = landingAt(least + count * step);
    obstacle ??= obstacleIn(sheet, landing.layout);
    const miss = landing.address - address;
    known.set(count, miss);
    return miss;
  };
  const isFit = (direct - least) % step === 0n;
  let guess = direct > least ? (direct - least) / step : 0n;
  let miss = missAt(guess);
  // The place is behind `low` and not behind `high`, and the first one is number 0.
  let [low, high] = [-1n, guess];
  if (miss < 0n) [low, high] = [guess, guess + (step - 1n - miss) / step];
  for (let isNear = true; miss !== 0n && high - low > 1n; isNear = !isNear) {
    // Most of the edits move the containers by the same distance at the next place too.
    guess = isNear ? guess - miss / step : (low + high) / 2n;
    if (guess <= low) guess = low + 1n;
    if (guess >= high) guess = high - 1n;
    miss = missAt(guess);
    if (miss < 0n) low = guess;
    else high = guess;
  }
  const over = missAt(high);
  if (over === 0n) return least + high * step;
  if (obstacle !== undefined) return obstacle;
  if (!isFit) return `Align to ${step} bytes`;
  return `${high === 0n ? "Min" : "Next"} ${addressText(address + over)}`;
}

function largest(values: readonly bigint[]) {
  return values.reduce((most, value) => (value > most ? value : most));
}

function roundedDown(value: bigint, step: bigint) {
  return (value / step) * step;
}

/** How far registers have to go so that the first of them gets a typed address, or a short reason. */
export function distanceFor(
  sheet: Sheet,
  nodes: readonly number[],
  { address, elementOf }: { readonly address: bigint; readonly elementOf: ElementOf },
  layoutWith: (distance: bigint) => Layout,
): bigint | string {
  const [first = -1] = nodes;
  const stepOf = (node: number) => sheet.registerStep(sheet.parent(node), sheet.width(node));
  const step = largest(nodes.map(stepOf));
  const offsets = nodes.map((node) => sheet.offset(node));
  const lowest = -largest(offsets.map((offset) => -offset));
  const isAligned = nodes.every((node, index) => (offsets[index] ?? 0n) % stepOf(node) === 0n);
  // Registers that are not at a multiple now come to one.
  const least = isAligned ? -roundedDown(lowest, step) : -sheet.offset(first);
  const direct = address - sheet.addressIn(first, elementOf);
  return placeFor(sheet, { address, direct, least, step }, (distance) => {
    const layout = layoutWith(distance);
    return { layout, address: layout.address(first, elementOf) };
  });
}

/**
 * Why an edit is not possible: a memory does not grow, and the page cannot tell where something goes
 * if it follows from what the map does not have.
 */
export function obstacleIn(sheet: Sheet, { unseen, overflow }: Layout) {
  if (overflow !== undefined) return `Outside ${sheet.name(overflow)}`;
  return unseen && `Hidden ${unseen.place} ${sheet.name(unseen.node)}`;
}

/** What comes onto something else beside these nodes or around them. */
export function conflictIn(sheet: Sheet, layout: Layout, nodes: Iterable<number>) {
  const [one, other] = layout.clash(Array.from(nodes, (node) => sheet.parent(node))) ?? [];
  if (one === undefined || other === undefined) return undefined;
  return one === other ? "Elements overlap" : `${sheet.name(one)} overlaps ${sheet.name(other)}`;
}
