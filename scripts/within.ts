import { spawn } from "node:child_process";
import { once } from "node:events";

/** A command that takes this many times its limit hangs. */
const HANGS = 3;

const [secondsAllowed, ...command] = process.argv.slice(2);
const limit = Number(secondsAllowed);
const [file = "", ...args] = command;
if (!(limit > 0) || file === "") throw new Error("Usage: within.ts <seconds> <command>");

const started = performance.now();
// Its own process group, so that the end of it is also the end of what it started.
const run = spawn(file, args, { stdio: "inherit", detached: true });
function stop() {
  if (run.pid !== undefined && run.exitCode === null) process.kill(-run.pid, "SIGKILL");
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

let isStopped = false;
const hanging = setTimeout(
  () => {
    isStopped = true;
    stop();
  },
  limit * HANGS * 1000,
);
await once(run, "exit");
clearTimeout(hanging);
const seconds = (performance.now() - started) / 1000;

const inTime = seconds <= limit;
const verdict = isStopped ? ` Stopped, because it hangs: ${command.join(" ")}` : " Too slow.";
console.log(
  `Command time: ${seconds.toFixed(2)} s. Limit: ${secondsAllowed} s.${inTime ? "" : verdict}`,
);
process.exitCode = run.exitCode === 0 && !inTime ? 1 : (run.exitCode ?? 1);
