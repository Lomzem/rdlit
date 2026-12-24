import { expect, test } from "bun:test";

function within(limit: string, script: string) {
  const command = ["bun", `${import.meta.dir}/within.ts`, limit, "bun", "-e", script];
  return Bun.spawnSync(command).exitCode;
}

test("passes a command that ends in time", () => {
  expect(within("30", "")).toBe(0);
});

test("fails a command that ends too late", () => {
  expect(within("0.1", "await Bun.sleep(150)")).toBe(1);
});

test("keeps the exit code of a command that fails", () => {
  expect(within("30", "process.exit(3)")).toBe(3);
});

test("fails without a usable limit", () => {
  expect(within("soon", "")).toBe(1);
});
