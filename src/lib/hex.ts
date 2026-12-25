/** `0x1F`, with zeros in front up to a number of digits. */
export function hexOf(value: bigint, digits = 0) {
  return `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
}
