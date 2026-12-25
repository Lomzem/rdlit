import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";

export type Content = string | Uint8Array;

const ENVIRONMENT = {
  PATH: process.env.PATH,
  HOME: "/nonexistent",
  LC_ALL: "C.UTF-8",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

/** The real git, without the settings of the user. */
export class Git {
  /** Seconds, so that commits get different times in a known order. */
  time = 1_700_000_000;

  constructor(readonly directory: string) {}

  static init(directory: string, ...options: string[]) {
    mkdirSync(directory, { recursive: true });
    const git = new Git(directory);
    git.run("init", "-q", "-b", "main", ...options);
    return git;
  }

  try(args: readonly string[], options: { input?: Content; env?: Record<string, string> } = {}) {
    const date = `${this.time} +0000`;
    return spawnSync("git", ["-c", "gc.auto=0", "-c", "protocol.file.allow=always", ...args], {
      cwd: this.directory,
      input: options.input,
      env: { ...ENVIRONMENT, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, ...options.env },
      maxBuffer: 2 ** 28,
    });
  }

  bytes(args: readonly string[], input?: Content): Buffer {
    const { status, stdout, stderr } = this.try(args, input === undefined ? {} : { input });
    if (status !== 0) throw new Error(`git ${args.join(" ")}: ${stderr.toString()}`);
    return stdout;
  }

  run(...args: string[]) {
    return this.bytes(args).toString().trimEnd();
  }

  write(path: string, content: Content) {
    const file = join(this.directory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  /** Stores an object without the checks of git, and returns the hash. */
  store(type: string, content: Content) {
    const body = Buffer.from(content);
    const whole = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
    const id = createHash("sha1").update(whole).digest("hex");
    this.write(`.git/objects/${id.slice(0, 2)}/${id.slice(2)}`, deflateSync(whole, { level: 1 }));
    return id;
  }

  /** Commits exactly these bytes, whatever the line-end settings are, and returns the hash. */
  commit(files: Readonly<Record<string, Content>>, message = "change") {
    this.time += 60;
    for (const [path, content] of Object.entries(files)) {
      this.write(path, content);
      const blob = this.bytes(["hash-object", "-w", "--stdin", "--no-filters"], content);
      this.run("update-index", "--add", "--cacheinfo", `100644,${blob.toString().trim()},${path}`);
    }
    this.run("commit", "-q", "--allow-empty", "-m", message);
    return this.run("rev-parse", "HEAD");
  }
}

export function scratch(name: string) {
  return mkdtempSync(join(tmpdir(), `rdlit-${name}-`));
}

/** The thorough checks take more time than each commit can wait. */
export const thorough = process.env.THOROUGH !== undefined;

export function roundsOf(few: number, many: number) {
  return Number(process.env.ROUNDS ?? (thorough ? many : few));
}

/** Changes some bytes of a healthy file, or cuts it. */
export function harm(content: Buffer, { below, pick }: ReturnType<typeof randomFrom>) {
  const at = below(content.length + 1);
  const [before, after] = [content.subarray(0, at), content.subarray(at + below(4))];
  const others = Buffer.from(Array.from({ length: below(4) }, () => below(256)));
  const flipped = Buffer.from(content);
  flipped[at] = (flipped[at] ?? 0) ^ (1 << below(8));
  return pick([before, flipped, Buffer.concat([before, others, after])]);
}

/** The same choices for the same seed. */
export function randomFrom(seed: number) {
  let state = (seed * 7919 + 1) % 2_147_483_647;
  const below = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
  function pick<A>(choices: readonly [A, ...A[]]): A {
    return choices[below(choices.length)] ?? choices[0];
  }
  return { below, pick };
}
