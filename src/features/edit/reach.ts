import type { ElementOf, Layout, Sheet } from "#features/compile";
import type { Steps } from "#lib/steps.ts";
import { addressText } from "./numbers.ts";

/** The places that a search can take: `least`, and then one after each `step`. */
interface Search {
  readonly address: bigint;
  /** The right place if the edit leaves everything around it where it is. */
  readonly direct: bigint;
  readonly least: bigint;
  readonly step: bigint;
  /** A place behind everything in the container. */
  readonly last: bigint;
  /** The address of a register that moves. It is no help to offer that one. */
  readonly own?: bigint;
}

/** The map after an edit, and the address that it gives. */
interface Landing {
  readonly layout: Layout;
  readonly address: bigint;
}

interface Ways {
  readonly landingAt: (place: bigint) => Steps<Landing>;
  /** What the user gets at an address, or why it is not possible. */
  readonly refusalAt: (place: bigint, address: bigint) => Steps<string | undefined>;
}

/** The places after the first one that can be the next free one. */
const NEAR = 16;

/**
 * The place that has a typed address after the edit, or a short reason if none has. The edit can
 * give the containers around it another address or size, so the place is not always the direct one.
 * A larger place always has a larger address.
 */
export function* placeFor(
  sheet: Sheet,
  { address, direct, least, step, last, own }: Search,
  { landingAt, refusalAt }: Ways,
): Steps<bigint | string> {
  let obstacle: string | undefined;
  function* addressAt(place: bigint): Steps<bigint> {
    const landing = yield* landingAt(place);
    obstacle ??= obstacleIn(sheet, landing.layout);
    return landing.address;
  }
  const isFit = (direct - least) % step === 0n;
  if (isFit && direct >= least && (yield* addressAt(direct)) === address) return direct;
  const lowest = yield* addressAt(least);
  if (lowest === address) return least;
  let place = least;
  if (lowest < address) {
    let low = 0n;
    let high = (address - lowest + step - 1n) / step;
    while (high - low > 1n) {
      const middle = (low + high) / 2n;
      if ((yield* addressAt(least + middle * step)) < address) low = middle;
      else high = middle;
    }
    place = least + high * step;
    if ((yield* addressAt(place)) === address) return place;
  }
  if (obstacle !== undefined) return obstacle;
  if (!isFit) return `Align to ${step} bytes`;
  let reason: string | undefined;
  const behind = least + ((last - least + step - 1n) / step) * step;
  const near = Array.from({ length: NEAR }, (_, index) => place + BigInt(index) * step);
  for (const next of behind > (near.at(-1) ?? 0n) ? [...near, behind] : near) {
    const free = yield* addressAt(next);
    if (free === own) continue;
    const refusal = yield* refusalAt(next, free);
    if (refusal === undefined) return `${next === least ? "Min" : "Next"} ${addressText(free)}`;
    reason ??= refusal;
  }
  return reason ?? "In use";
}

function largest(values: readonly bigint[]) {
  return values.reduce((most, value) => (value > most ? value : most));
}

function roundedDown(value: bigint, step: bigint) {
  return (value / step) * step;
}

/** How far registers have to go so that the first of them gets a typed address, or a short reason. */
export function* distanceFor(
  sheet: Sheet,
  nodes: readonly number[],
  { address, elementOf }: { readonly address: bigint; readonly elementOf: ElementOf },
  {
    layoutWith,
    refusalAt,
  }: { readonly layoutWith: (distance: bigint) => Steps<Layout> } & Pick<Ways, "refusalAt">,
): Steps<bigint | string> {
  const [first = -1] = nodes;
  const stepOf = (node: number) => sheet.registerStep(sheet.parent(node), sheet.width(node));
  const step = largest(nodes.map(stepOf));
  const offsets = nodes.map((node) => sheet.offset(node));
  const lowest = -largest(offsets.map((offset) => -offset));
  const isAligned = nodes.every((node, index) => (offsets[index] ?? 0n) % stepOf(node) === 0n);
  // Registers that are not at a multiple now come to one.
  const least = isAligned ? -roundedDown(lowest, step) : -sheet.offset(first);
  const own = sheet.addressIn(first, elementOf);
  const direct = address - own;
  const last = largest(nodes.map((node) => endAround(sheet, sheet.parent(node)))) - lowest;
  function* landingAt(distance: bigint): Steps<Landing> {
    const layout = yield* layoutWith(distance);
    return { layout, address: layout.address(first, elementOf) };
  }
  return yield* placeFor(
    sheet,
    { address, direct, least, step, last, own },
    { landingAt, refusalAt },
  );
}

/** Where everything in a container ends. */
export function endAround(sheet: Sheet, parent: number) {
  return sheet.largestEnd(parent + 1, parent < 0 ? sheet.size : sheet.end(parent));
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
export function* conflictIn(
  sheet: Sheet,
  layout: Layout,
  nodes: Iterable<number>,
): Steps<string | undefined> {
  const [one, other] = (yield* layout.clash(Array.from(nodes, (node) => sheet.parent(node)))) ?? [];
  if (one === undefined || other === undefined) return undefined;
  return one === other ? "Elements overlap" : `${sheet.name(one)} overlaps ${sheet.name(other)}`;
}
