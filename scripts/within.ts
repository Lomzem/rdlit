// Runs a command and fails if it fails or takes longer than the limit.
// Usage: bun scripts/within.ts <seconds> <command...>
const [limit, ...command] = process.argv.slice(2);

const started = performance.now();
const { exitCode } = Bun.spawnSync(command, { stdio: ["inherit", "inherit", "inherit"] });
const seconds = (performance.now() - started) / 1000;

const inTime = seconds <= Number(limit);
console.log(
  `Command time: ${seconds.toFixed(2)} s. Limit: ${limit} s.${inTime ? "" : " Too slow."}`,
);
process.exitCode = exitCode || (inTime ? 0 : 1);
