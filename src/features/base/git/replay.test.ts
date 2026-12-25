import { afterAll, beforeAll, expect, mock, setDefaultTimeout, spyOn, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { Git, roundsOf, scratch, thorough } from "../../../../tests/base/git.ts";
import {
  answerTo,
  Disk,
  handlesOn,
  type Operation,
  type Snapshot,
} from "../../../../tests/base/moments.ts";
import { tracesOf } from "../../../../tests/base/traces.ts";
import { Repository } from "./repository.ts";

// Each test starts git many times, which is slow on a busy machine.
setDefaultTimeout(60_000);

const OBJECTS = ".git/objects";
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const NONE = -1;

const State = Schema.Struct({
  ref: Schema.Struct({ loose: Schema.Number, packed: Schema.Number }),
  loose: Schema.Array(Schema.Number),
  packs: Schema.Union([
    Schema.Array(Schema.Struct({ stamp: Schema.Number, holds: Schema.Array(Schema.Number) })),
    Schema.Record(
      Schema.String,
      Schema.Struct({ stamp: Schema.Number, holds: Schema.Array(Schema.Number) }),
    ),
  ]),
  asked: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      check: Schema.Boolean,
      base: Schema.Number,
      revision: Schema.Number,
      // TLC sorts a set. A pack is a name and, after the look, its stamp.
      listed: Schema.Array(Schema.Union([Schema.Number, Schema.Array(Schema.Number)])),
      outcome: Schema.String,
    }),
  ),
});
type State = typeof State.Type;
type Asked = State["asked"][number];

const seed = Number(process.env.SEED ?? 1);
const turn = () => new Promise((resolve) => setImmediate(resolve));

const { subtle } = crypto;
const digest = subtle.digest.bind(subtle);
/** The hashes that run in other threads. They take any number of turns. */
let hashes = 0;

let git: Git;
/** The commits of the revisions. They have no file, so a request reads one object. */
let ids: string[] = [];
const packed = new Map<string, readonly (readonly [string, Uint8Array<ArrayBuffer>])[]>();
const files = new Map<string, Uint8Array<ArrayBuffer>>();

beforeAll(() => {
  spyOn(subtle, "digest").mockImplementation((algorithm, data) => {
    hashes += 1;
    return digest(algorithm, data).finally(() => {
      hashes -= 1;
    });
  });
  git = Git.init(scratch("replay"));
  ids = [0, 1, 2].map((revision) =>
    git
      .bytes(["commit-tree", EMPTY_TREE, "-m", `${revision}`])
      .toString()
      .trim(),
  );
});
afterAll(() => {
  mock.restore();
  rmSync(git.directory, { recursive: true });
});

function once<A>(all: Map<string, A>, key: string, make: () => A) {
  const value = all.get(key) ?? make();
  all.set(key, value);
  return value;
}

/** The files stay the same objects while the model does not change them. */
function fileOf(key: string, content: () => string | Uint8Array) {
  return once(files, key, () => new Uint8Array(Buffer.from(content())));
}

function packOf(holds: readonly number[]) {
  return once(packed, holds.join(), () => {
    const input = holds.map((revision) => `${ids[revision]}\n`).join("");
    const name = `${holds.join("")}x`;
    const id = git.bytes(["pack-objects", "-q", name], input).toString().trim();
    return ["pack", "idx"].map((kind) => {
      const file = join(git.directory, `${name}-${id}.${kind}`);
      return [kind, new Uint8Array(readFileSync(file))] as const;
    });
  });
}

function packsIn({ packs }: State) {
  // TLC writes a function from 1 as a list.
  return Object.entries(packs).map(
    ([key, pack]) => [Array.isArray(packs) ? Number(key) + 1 : Number(key), pack] as const,
  );
}

function diskOf(state: State): Snapshot {
  const { ref, loose } = state;
  const branch = "refs/heads/main";
  const disk = new Map<string, Uint8Array<ArrayBuffer> | undefined>([
    [".git", undefined],
    [OBJECTS, undefined],
    [`${OBJECTS}/pack`, undefined],
    // Git leaves such a file after an interrupt. With it, each look opens a file.
    [`${OBJECTS}/pack/tmp.pack`, fileOf("tmp", () => "")],
    [".git/refs", undefined],
    [".git/refs/heads", undefined],
    [".git/HEAD", fileOf("HEAD", () => `ref: ${branch}\n`)],
    ["regs.rdl", fileOf("open", () => "")],
  ]);
  for (const id of ids) disk.set(`${OBJECTS}/${id.slice(0, 2)}`, undefined);
  if (ref.loose !== NONE) {
    disk.set(
      `.git/${branch}`,
      fileOf(`ref ${ref.loose}`, () => `${ids[ref.loose]}\n`),
    );
  }
  if (ref.packed !== NONE) {
    const line = () => `${ids[ref.packed]} ${branch}\n`;
    disk.set(".git/packed-refs", fileOf(`packed ${ref.packed}`, line));
  }
  for (const revision of loose) {
    const id = ids[revision] ?? "";
    const path = `${OBJECTS}/${id.slice(0, 2)}/${id.slice(2)}`;
    disk.set(
      path,
      fileOf(id, () => readFileSync(join(git.directory, path))),
    );
  }
  for (const [name, { stamp, holds }] of packsIn(state)) {
    for (const [kind, content] of packOf(holds)) {
      const path = `${OBJECTS}/pack/pack-${name}.${kind}`;
      disk.set(
        path,
        fileOf(`${name} ${stamp} ${holds.join()} ${kind}`, () => content),
      );
    }
  }
  return disk;
}

/** The step of the model that an operation begins or goes on with. */
function stepOf({ kind, path }: Operation) {
  if (path === ".git/packed-refs") return "packed";
  if (/^\.git\/(?:HEAD|refs)/u.test(path)) return "ref";
  if (path.startsWith(`${OBJECTS}/pack/`)) return kind === "open" ? "stat" : "pack";
  // The directories of the model always exist.
  if (kind === "find" && path.lastIndexOf("/") <= OBJECTS.length) return undefined;
  if (path === `${OBJECTS}/pack`) return "list";
  if (path.startsWith(`${OBJECTS}/`)) return kind === "list" ? "look" : "loose";
  return undefined;
}

interface Held {
  readonly step: string;
  readonly path: string;
  readonly release: () => void;
}

/** One request to the code, which waits before each file operation. */
class Lane {
  held: Held[] = [];
  answer: string | undefined;
  /** The way to the settings and the replacements is not in the model. */
  #started = false;
  #looks = false;

  gate(operation: Operation) {
    const step = this.#stepOf(operation);
    if (step === undefined || this.answer !== undefined) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held.push({ step, path: operation.path, release: resolve });
    return promise;
  }

  #stepOf(operation: Operation) {
    const { kind, path } = operation;
    if (path === ".git/HEAD" && kind === "open") this.#started = true;
    if (!this.#started) return undefined;
    const step = stepOf(operation);
    if (step === "look") this.#looks = true;
    // The same operation belongs to a look or to a read.
    if (step !== "loose" || kind !== "open") return step;
    return this.#looks ? "look" : "loose";
  }

  release(isWanted: (held: Held) => boolean) {
    const wanted = this.held.filter(isWanted);
    this.held = this.held.filter((held) => !isWanted(held));
    for (const { release } of wanted) release();
    return wanted.length > 0;
  }

  get isQuiet() {
    return this.answer !== undefined || this.held.length > 0;
  }
}

function outcomeOf({ check, outcome, revision }: Asked) {
  if (outcome === "missing") return "missing-object";
  return !check && outcome === "text" ? ids[revision] : outcome;
}

class Replay {
  readonly #states: Snapshot[] = [];
  readonly #disk = new Disk(this.#states);
  readonly #repository = new Repository(...handlesOn(this.#disk, "regs.rdl"));
  readonly #lanes = [new Lane(), new Lane()];
  readonly #current = new AsyncLocalStorage<Lane>();

  constructor() {
    this.#disk.isSorted = true;
    this.#disk.gate = (operation) => this.#current.getStore()?.gate(operation) ?? Promise.resolve();
  }

  show(state: State) {
    this.#states.push(diskOf(state));
    this.#disk.now = this.#states.length - 1;
  }

  /** Two requests that need one pack wait for the same operation, and only one of them holds it. */
  async #quiet(lane: Lane) {
    const others = this.#lanes.filter((other) => other !== lane);
    for (let turns = 0; !lane.isQuiet; turns = hashes > 0 ? 0 : turns + 1) {
      const isShared = others.some(({ held }) => held.some(({ step }) => step === "pack"));
      if (isShared && turns > 20) return;
      await turn();
    }
  }

  async ask(index: number, { check, base }: Asked) {
    const lane = this.#lanes[index];
    if (!lane) return;
    const head = { ref: "HEAD" };
    const question = check
      ? Effect.map(this.#repository.resolve(head), (id) => (id === ids[base] ? "same" : "other"))
      : Effect.map(this.#repository.history(head, undefined), ({ start }) => start);
    void this.#current.run(lane, async () => {
      lane.answer = await answerTo<string, string>(question);
    });
    await this.#quiet(lane);
  }

  async step(index: number, before: Asked, after: Asked, holds: readonly number[]) {
    const lane = this.#lanes[index];
    if (!lane) return;
    if (before.at === "pack") await this.#readPack(lane, before, holds);
    else {
      while (!lane.isQuiet) await turn();
      expect(lane.held.map(({ step }) => step)).toContain(before.at);
      while (lane.release(({ step }) => step === before.at)) await this.#quiet(lane);
    }
    if (after.at === "done") {
      while (lane.answer === undefined && lane.held.length === 0) await turn();
      expect(lane.answer).toBe(outcomeOf(after));
    }
  }

  async #readPack(lane: Lane, { listed, revision }: Asked, holds: readonly number[]) {
    const [name] = [listed[0]].flat();
    if (name === undefined) return;
    const isIndex = ({ path }: Held) => path === `${OBJECTS}/pack/pack-${name}.idx`;
    const isPack = ({ path }: Held) => path === `${OBJECTS}/pack/pack-${name}.pack`;
    const needed = holds.includes(revision) ? [isIndex, isPack] : [isIndex];
    for (const isNeeded of needed) {
      const isRead = (held: Held) => held.step === "pack" && isNeeded(held);
      const others = lane.isQuiet ? [lane] : this.#lanes;
      for (const other of others) if (other.release(isRead)) await this.#quiet(other);
      await this.#quiet(lane);
    }
  }

  async end() {
    this.#disk.gate = () => Promise.resolve();
    for (const lane of this.#lanes) lane.release(() => true);
    await turn();
  }
}

/** Gives what the requests came to. */
async function follow(states: readonly State[]) {
  const replay = new Replay();
  const holdsOf = new Map<string, readonly number[]>();
  const reached: string[] = [];
  const steps: string[] = [];
  for (const [at, state] of states.entries()) {
    for (const [name, { stamp, holds }] of packsIn(state)) holdsOf.set(`${name},${stamp}`, holds);
    const last = states[at - 1];
    const index = state.asked.findIndex((asked, lane) => !Bun.deepEquals(asked, last?.asked[lane]));
    const [before, after] = [last?.asked[index], state.asked[index]];
    if (!before || !after) {
      replay.show(state);
      steps.push("git");
      continue;
    }
    steps.push(`${index}:${before.at}`);
    const holds = holdsOf.get(String(before.listed[0])) ?? [];
    const step =
      before.at === "idle" ? replay.ask(index, after) : replay.step(index, before, after, holds);
    await step.catch((cause: unknown) =>
      expect.unreachable(`${steps.join(" ")}: ${Bun.inspect(cause)}`),
    );
    reached.push(after.at === "done" ? after.outcome : after.at);
  }
  await replay.end();
  return reached;
}

test.skipIf(!thorough)("takes the steps of spec/Base.tla to the same answers", async () => {
  const count = roundsOf(0, 3000);
  const variables = ["ref", "loose", "packs", "asked"];
  const traces = await tracesOf({ seed, count, depth: 80, variables });
  const reached = new Set<string>();
  for (const trace of traces) {
    const states = Schema.decodeUnknownSync(Schema.Array(State))(trace);
    for (const place of await follow(states)) reached.add(place);
  }
  const steps = ["ref", "packed", "pack", "loose", "look", "list", "stat"];
  const answers = ["text", "missing", "changed", "same", "other"];
  expect([...reached].toSorted()).toEqual([...steps, ...answers].toSorted());
});
