import { expect, test } from "bun:test";
import { dirname } from "node:path";
import { scripts } from "../package.json";
import { checksOf } from "./checks.ts";

const all = new Map(Object.entries(scripts));

/** The command of a script, with the commands of the scripts that it runs. */
function commandOf(name: string): string {
  const command = all.get(name) ?? "";
  return command.replace(/bun run ([\w:]+)/gu, (_, inner: string) => commandOf(inner));
}

/** Whether this command runs the tests of a file. */
function runs(command: string, file: string) {
  const isUnit = file.endsWith(".test.ts");
  const [, rest] = command.split(isUnit ? "bun test " : "playwright test");
  if (rest === undefined) return false;
  const words = rest.split(" ").filter((word) => word !== "" && !word.startsWith("-"));
  if (isUnit) return words.some((word) => file.startsWith(word));
  const config = words.find((word) => word.endsWith("playwright.config.ts"));
  const names = words.filter((word) => word !== config);
  const isThere = dirname(file) === (config === undefined ? "tests" : dirname(config));
  return isThere && (names.length === 0 || names.some((name) => file.includes(name)));
}

test("each test file is in a job of CI", async () => {
  const checks = [...(await checksOf("fast")), ...(await checksOf("thorough"))];
  const commands = checks.flatMap((check) => commandOf(check).split(" && "));
  const files = [...new Bun.Glob("{src,scripts,tools,tests}/**/*.{test,spec}.ts").scanSync(".")];
  const own = files.filter((file) => !file.includes("node_modules"));
  expect(own.length).toBeGreaterThan(0);
  const missing = own.filter((file) => !commands.some((command) => runs(command, file)));
  expect(missing).toEqual([]);
});
