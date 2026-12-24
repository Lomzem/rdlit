import { expect, test } from "bun:test";

function within(limit: string, ...command: string[]) {
  return Bun.spawnSync(["bun", `${import.meta.dir}/within.ts`, limit, ...command]).exitCode;
}

test("passes a command that ends in time", () => {
  expect(within("30", "true")).toBe(0);
});

test("fails a command that ends too late", () => {
  expect(within("0.1", "sleep", "0.15")).toBe(1);
});

test("keeps the exit code of a command that fails", () => {
  expect(within("30", "bash", "-c", "exit 3")).toBe(3);
});

test("fails a command that a signal ends", () => {
  expect(within("30", "bash", "-c", "kill -9 $$")).toBe(1);
});

test("fails without a usable limit", () => {
  expect(within("soon", "true")).toBe(1);
});
