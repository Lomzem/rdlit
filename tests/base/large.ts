import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";

const COMMITS = 20_000;
const BLOCKS = 40;
const FILES = 50;
const TARGET_CHANGES_EVERY = 40;

export const LARGE_FILE = "ip/block0/regs/block0.rdl";

function data(content: string) {
  return `data ${Buffer.byteLength(content)}\n${content}\n`;
}

function registers(block: number, file: number, revision: number) {
  const lines = Array.from(
    { length: 60 },
    (_, index) =>
      `  reg { field { sw=rw; hw=r; } value[31:0] = ${(block * 7919 + file * 104_729 + index * 31) % 65_536}; } r${index} @ 0x${(index * 4).toString(16)};`,
  );
  return `addrmap block${block} {\n  // revision ${revision}\n${lines.join("\n")}\n};\n`;
}

function pathOf(block: number, file: number) {
  return file === 0
    ? `ip/block${block}/regs/block${block}.rdl`
    : `ip/block${block}/regs/part${file}.rdl`;
}

function change(commit: number) {
  if (commit % TARGET_CHANGES_EVERY === 0) return [0, 0] as const;
  return [1 + ((commit * 13) % (BLOCKS - 1)), (commit * 31) % FILES] as const;
}

function write(block: number, file: number, revision: number) {
  return `M 100644 inline ${pathOf(block, file)}\n${data(registers(block, file, revision))}`;
}

function history() {
  const first = Array.from({ length: BLOCKS * FILES }, (_, index) =>
    write(Math.floor(index / FILES), index % FILES, 0),
  ).join("");
  return Array.from({ length: COMMITS }, (_, index) => {
    const by = `Test <test@example.com> ${1_600_000_000 + index * 600} +0000\n`;
    const files = index === 0 ? first : write(...change(index), index);
    return `commit refs/heads/main\nauthor ${by}committer ${by}${data(`change ${index}`)}${files}\n`;
  }).join("");
}

/** A repository with about 100,000 objects, whose commits change one file each. */
export async function createLargeRepository(directory: string) {
  await rm(directory, { recursive: true, force: true });
  const git = (args: string[], input?: string) => {
    const { status, stderr, stdout } = spawnSync("git", ["-C", directory, ...args], {
      input,
      encoding: "utf8",
      maxBuffer: 2 ** 28,
    });
    if (status !== 0) throw new Error(stderr);
    return stdout;
  };
  spawnSync("git", ["init", "-q", "-b", "main", directory]);
  git(["fast-import", "--quiet", "--depth=50"], history());
  git(["repack", "-adq", "--threads=4"]);
  git(["checkout", "-q", "main"]);
  return git;
}
