import { join } from "node:path";
import { Glob } from "bun";

const WORKERS = "/_app/immutable/workers/";
const NETWORK = /\bfetch\(|XMLHttpRequest|WebSocket|EventSource|info\/refs/u;
const STARTS = /new (?:Shared)?Worker\((?:(?:new URL\()*(["'`])(?<url>.*?)\1)?/gu;

/** The value of a directive, or of the one that the browser takes in its place. */
function connectSource(headers: string) {
  const [, rule = ""] = headers.split(`\n${WORKERS}*\n`);
  const [own = ""] = rule.split(/\n(?=\S)/u);
  const [, policy = ""] = /^\s+Content-Security-Policy:(.*)$/mu.exec(own) ?? [];
  const directives = new Map(
    policy.split(";").map((directive) => {
      const [name = "", ...values] = directive.trim().split(/\s+/u);
      return [name, values.join(" ")];
    }),
  );
  return directives.get("connect-src") ?? directives.get("default-src");
}

/** A Worker does not get the policy of its page, so each one needs the rule of `static/_headers`. */
export async function problemsOf(build: string) {
  const problems: string[] = [];
  if (connectSource(await Bun.file(join(build, "_headers")).text()) !== "'none'") {
    problems.push(`_headers: ${WORKERS}* does not block the network`);
  }
  for await (const path of new Glob("_app/**/*.js").scan(build)) {
    const code = await Bun.file(join(build, path)).text();
    if (`/${path}`.startsWith(WORKERS) && NETWORK.test(code)) {
      problems.push(`${path}: has a call for the network`);
    }
    for (const { groups } of code.matchAll(STARTS)) {
      const url = new URL(groups?.url ?? "", `https://rdlit.invalid/${path}`);
      if (!url.pathname.startsWith(WORKERS)) {
        problems.push(`${path}: starts a Worker outside ${WORKERS}`);
      }
    }
  }
  return problems;
}

const [build] = process.argv.slice(2);
if (import.meta.main && build !== undefined) {
  const problems = await problemsOf(build);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
}
