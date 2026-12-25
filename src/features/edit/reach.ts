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
 * A larger place always has a larger address.
 */
export function placeFor(
  sheet: Sheet,
  { address, direct, least, step }: Search,
  landingAt: (place: bigint) => Landing,
): bigint | string {
  let obstacle: string | undefined;
  const addressAt = (place: bigint) => {
    const landing = landingAt(place);
    obstacle ??= obstacleIn(sheet, landing.layout);
    return landing.address;
  };
  const isFit = (direct - least) % step === 0n;
  if (isFit && direct >= least && addressAt(direct) === address) return direct;
  const lowest = addressAt(least);
  if (lowest === address) return least;
  let next = lowest;
  if (lowest < address) {
    let low = 0n;
    let high = (address - lowest + step - 1n) / step;
    while (high - low > 1n) {
      const middle = (low + high) / 2n;
      if (addressAt(least + middle * step) < address) low = middle;
      else high = middle;
    }
    const place = least + high * step;
    next = addressAt(place);
    if (next === address) return place;
  }
  if (obstacle !== undefined) return obstacle;
  if (!isFit) return `Align to ${step} bytes`;
  return `${lowest > address ? "Min" : "Next"} ${addressText(next)}`;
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
  if (unseen === undefined) return undefined;
  const isEnd = sheet.hasUnseenEnd(unseen);
  return `Hidden ${isEnd ? "in" : "before"} ${sheet.name(unseen)}`;
}
