const [secondsAllowed, ...command] = process.argv.slice(2);

const started = performance.now();
const { exitCode } = Bun.spawnSync(command, { stdio: ["inherit", "inherit", "inherit"] });
const seconds = (performance.now() - started) / 1000;

const inTime = seconds <= Number(secondsAllowed);
console.log(
  `Command time: ${seconds.toFixed(2)} s. Limit: ${secondsAllowed} s.${inTime ? "" : " Too slow."}`,
);
process.exitCode = exitCode === 0 && !inTime ? 1 : (exitCode ?? 1);
