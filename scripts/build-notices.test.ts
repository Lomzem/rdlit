import { expect, test } from "bun:test";
import { PACKAGE_NOTICES, packageNotices } from "./build-notices.ts";

test("the notices name the fonts and the packages of this build", async () => {
  expect(await Bun.file(PACKAGE_NOTICES).text()).toBe(await packageNotices());
});
