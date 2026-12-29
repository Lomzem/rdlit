import { expect, test } from "bun:test";
import { endpoints, slideTo } from "./bit-range.ts";

test("clearing an endpoint does not turn it into bit zero or a single-bit range", () => {
  expect(endpoints(" 0 ")).toEqual({ msb: 0, lsb: 0 });
  expect(endpoints("0:")).toEqual({ msb: 0, lsb: NaN });
  expect(endpoints(":7")).toEqual({ msb: NaN, lsb: 7 });
});

test("a handle reaches every legal bit but cannot pass the other handle in either numbering order", () => {
  for (const msb0 of [false, true]) {
    for (let fixed = 0; fixed < 8; fixed += 1) {
      const single = { msb: fixed, lsb: fixed };
      for (let target = 0; target < 8; target += 1) {
        const left = msb0 ? target < fixed : target > fixed;
        const msb = slideTo(single, "msb", target, 8, msb0);
        const lsb = slideTo(single, "lsb", target, 8, msb0);
        expect(msb).toBe(left ? target : fixed);
        expect(lsb).toBe(left ? fixed : target);
      }
    }
  }
});
