import { checksOf } from "./checks.ts";

const [name = "", order = ""] = process.argv.slice(2);
const checks = await checksOf(name);

const { exitCode } = Bun.spawnSync(["bun", "run", order, "--no-exit-on-error", ...checks], {
  stdio: ["inherit", "inherit", "inherit"],
});
process.exitCode = exitCode ?? 1;
