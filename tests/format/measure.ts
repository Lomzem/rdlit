import { chromium, firefox } from "@playwright/test";

const URL = "http://127.0.0.1:4374";
const server = Bun.spawn(
  [
    "wrangler",
    "dev",
    "--assets=.svelte-kit/format-site",
    "--ip=127.0.0.1",
    "--port=4374",
    "--inspector-port=0",
    "--persist-to=.wrangler/measure",
  ],
  { cwd: `${import.meta.dir}/../..`, stdout: "ignore", stderr: "ignore" },
);
while (!(await fetch(URL).catch(() => undefined))?.ok) await Bun.sleep(100);

/** Registers in the layout of the formatter, or with two spaces and no blanks around "=". */
function registers(count: number, tidy: boolean) {
  const [indent, equals] = tidy ? ["    ", " = "] : ["  ", "="];
  const one = (index: number) =>
    [
      "reg {",
      `${indent}name${equals}"Register ${index}";`,
      `${indent}desc${equals}"Holds the value of channel ${index}";`,
      `${indent}field {`,
      `${indent}${indent}sw${equals}rw;`,
      `${indent}${indent}hw${equals}r;`,
      `${indent}} value[7:0]${equals}0;`,
      `} r${index} @ 0x${(4 * index).toString(16)};`,
    ]
      .map((line) => `${indent}${line}\n`)
      .join("");
  return `addrmap top {\n${Array.from({ length: count }, (_, index) => one(index)).join("")}};\n`;
}

const SIZES = [
  { count: 44, runs: 15 },
  { count: 1000, runs: 11 },
  { count: 65_535, runs: 3 },
];

for (const [name, type] of Object.entries({ chromium, firefox })) {
  const browser = await type.launch(name === "chromium" ? { channel: "chromium" } : {});
  const page = await browser.newPage();
  await page.goto(URL, { waitUntil: "networkidle" });
  const measure = (source: string, call: "all" | "touched", times: number) =>
    page.evaluate(
      async ({ text, kind, runs }) => {
        const middle = text.indexOf("Register", text.length / 2);
        const durations: number[] = [];
        let pause = 0;
        let result = "";
        for (let run = 0; run < runs; run += 1) {
          const started = performance.now();
          let last = started;
          const ticking = setInterval(() => {
            pause = Math.max(pause, performance.now() - last);
            last = performance.now();
          });
          const answer = await (kind === "all"
            ? formatter.all(text)
            : formatter.touched(text, [{ from: middle, to: middle + 1 }]));
          durations.push(performance.now() - started);
          pause = Math.max(pause, performance.now() - last);
          clearInterval(ticking);
          result = typeof answer === "string" ? answer : `${answer.length} changes`;
        }
        const [least, median, most] = [0, runs >> 1, runs - 1].map((index) =>
          Math.round(durations.toSorted((a, b) => a - b)[index] ?? 0),
        );
        return `${median} ms (${least} to ${most}), page stops ${Math.round(pause)} ms, ${result}`;
      },
      { text: source, kind: call, runs: times },
    );
  console.log(`${name}, first use: ${await measure(registers(1, false), "all", 1)}`);
  for (const { count, runs } of SIZES) {
    for (const tidy of [true, false]) {
      const text = registers(count, tidy);
      const label = `${name}, ${count} registers, ${(text.length / 1e6).toFixed(2)} MB, ${tidy ? "formatted" : "not formatted"}`;
      console.log(`${label}, all: ${await measure(text, "all", runs)}`);
      console.log(`${label}, touched: ${await measure(text, "touched", runs)}`);
    }
  }
  await browser.close();
}
server.kill();
