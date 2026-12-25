import { Effect } from "effect";
import { NoBase, type Reason } from "../errors.ts";
import {
  isObjectId,
  type ObjectId,
  type Request,
  type Version,
  type Versions,
} from "../protocol.ts";
import { decode } from "../text.ts";
import { attributesOf } from "./attributes.ts";
import { isTrue, parseConfig, settingsOf, type Settings } from "./config.ts";
import { sha1 } from "./files.ts";
import { Graph, type CommitNode, type Entries, type Replacements } from "./graph.ts";
import { History } from "./history.ts";
import { conversionsOf, lineEndsOf } from "./line-ends.ts";
import { locate, type Location } from "./locate.ts";
import { Objects } from "./objects.ts";
import { Packs } from "./pack.ts";
import { readFile, readShallow, Refs } from "./refs.ts";

const PREFIX = /^[0-9a-f]{4,40}$/u;
const MAX_HISTORIES = 4;

/** What stays right while the path of the file and the replacements stay the same. */
interface Known {
  readonly key: string;
  readonly entries: Entries;
  readonly histories: Map<string, History>;
}

interface Opened extends Location, Known {
  readonly settings: Settings;
  readonly refs: Refs;
  readonly objects: Objects;
  readonly graph: Graph;
}

type After = Extract<Request, { kind: "history" }>["after"];

function noBase(reason: Reason) {
  return new NoBase({ reason });
}

const configAt = Effect.fnUntraced(function* (git: FileSystemDirectoryHandle, name: string) {
  return parseConfig((yield* readFile(git, name)) ?? "") ?? (yield* noBase("damaged"));
});

const readSettings = Effect.fnUntraced(function* (git: FileSystemDirectoryHandle) {
  const shared = yield* configAt(git, "config");
  const own = isTrue(shared, "extensions.worktreeconfig")
    ? yield* configAt(git, "config.worktree")
    : [];
  const settings = settingsOf(new Map([...shared, ...own]));
  return typeof settings === "string" ? yield* noBase(settings) : settings;
});

/** Whether a file has a line that is neither empty nor a comment. */
const hasLines = Effect.fnUntraced(function* (git: FileSystemDirectoryHandle, name: string) {
  return /^[^#\n]/mu.test((yield* readFile(git, name)) ?? "");
});

const isElsewhere = Effect.fnUntraced(function* (git: FileSystemDirectoryHandle) {
  const shared = yield* readFile(git, "commondir");
  return shared !== undefined || (yield* hasLines(git, "objects/info/alternates"));
});

const replacementsOf = Effect.fnUntraced(function* (refs: Refs, { replaceRefs: used }: Settings) {
  const byId = new Map<ObjectId, ObjectId>();
  const replacements: Replacements = { byId, used };
  if (used === false) return replacements;
  for (const name of yield* refs.list("refs/replace")) {
    // Git reads this much of the last name and ignores the rest.
    const replaced = name
      .slice(name.lastIndexOf("/") + 1)
      .slice(0, 40)
      .toLowerCase();
    if (!isObjectId(replaced)) continue;
    const id = yield* refs.resolve(name);
    if (id !== undefined) byId.set(replaced, id);
  }
  return replacements;
});

/** Answers the requests of one tab about one file. */
export class Repository {
  readonly #folder: FileSystemDirectoryHandle;
  readonly #file: FileSystemFileHandle;
  readonly #packs = new Packs();
  #known: Known | undefined;

  constructor(folder: FileSystemDirectoryHandle, file: FileSystemFileHandle) {
    this.#folder = folder;
    this.#file = file;
  }

  get versions(): Effect.Effect<Versions, NoBase> {
    return Effect.gen({ self: this }, function* () {
      const { refs } = yield* this.#open;
      return {
        branch: yield* refs.branch,
        branches: yield* refs.list("refs/heads"),
        remoteBranches: yield* refs.list("refs/remotes"),
        tags: yield* refs.list("refs/tags"),
      };
    });
  }

  /** The object that a version names now. For an annotated tag, that is the tag. */
  resolve(version: Version) {
    return Effect.flatMap(this.#open, (opened) => named(opened, version));
  }

  readonly read = Effect.fnUntraced({ self: this }, function* (this: Repository, version: Version) {
    const opened = yield* this.#open;
    const id = yield* named(opened, version);
    return yield* readFrom(opened, id).pipe(whileNamed(opened, version, id));
  });

  readonly history = Effect.fnUntraced(
    { self: this },
    function* (this: Repository, version: Version, after: After) {
      const opened = yield* this.#open;
      const id = yield* named(opened, version);
      const start = yield* commitOf(opened, id).pipe(whileNamed(opened, version, id));
      if (yield* hasLines(opened.git, "info/grafts")) return yield* noBase("grafts");
      const history = yield* historyFrom(opened, start);
      if (after && after.key !== history.key) return yield* noBase("changed");
      return { start: start.id, ...(yield* history.partAfter(opened.graph, after?.skip ?? 0)) };
    },
  );

  get #open(): Effect.Effect<Opened, NoBase> {
    return Effect.gen({ self: this }, function* () {
      const location = yield* locate(this.#folder, this.#file);
      if (yield* isElsewhere(location.git)) return yield* noBase("linked");
      const settings = yield* readSettings(location.git);
      const refs = new Refs(location.git);
      const replacements = yield* replacementsOf(refs, settings);
      const key = JSON.stringify([location.path, [...replacements.byId], replacements.used]);
      if (this.#known?.key !== key) {
        this.#known = { key, entries: new Map(), histories: new Map() };
      }
      const known = this.#known;
      const objects = new Objects(location.git, this.#packs);
      const graph = new Graph(objects, replacements, known.entries);
      return { ...location, ...known, settings, refs, objects, graph };
    });
  }
}

const named = Effect.fnUntraced(function* (opened: Opened, version: Version) {
  if ("commit" in version) return yield* expanded(opened, version.commit.toLowerCase());
  const { ref } = version;
  const id =
    ref === "HEAD" || ref.startsWith("refs/") ? yield* opened.refs.resolve(ref) : undefined;
  return id ?? (yield* noBase(ref === "HEAD" ? "no-commits" : "unknown-version"));
});

/** Like git, a short hash of one commit and other objects names the commit. */
const expanded = Effect.fnUntraced(function* ({ objects, graph }: Opened, prefix: string) {
  if (!PREFIX.test(prefix)) return yield* noBase("unknown-version");
  const candidates = yield* objects.expand(prefix);
  const commits: ObjectId[] = [];
  for (const id of candidates) if (yield* graph.commitOf(id)) commits.push(id);
  const [only, other] = commits;
  if (only === undefined) return yield* noBase("unknown-version");
  return other === undefined ? only : yield* noBase("ambiguous-version");
});

const commitOf = Effect.fnUntraced(function* ({ graph }: Opened, id: ObjectId) {
  return (yield* graph.commitOf(id)) ?? (yield* noBase("unknown-version"));
});

/** A commit can go away only when its branch or tag moved on. */
function whileNamed(opened: Opened, version: Version, id: ObjectId) {
  const again = (failure: NoBase) => {
    if (failure.reason !== "missing-object" || "commit" in version) return Effect.fail(failure);
    return Effect.flatMap(named(opened, version), (now) =>
      Effect.fail(now === id ? failure : noBase("changed")),
    );
  };
  return <A>(read: Effect.Effect<A, NoBase>) => read.pipe(Effect.catch(again));
}

function pathsOf({ path, settings }: Opened) {
  // macOS can give a decomposed name for the composed one that git stores.
  const composed = path.map((name) => name.normalize("NFC"));
  return settings.precomposeUnicode ? [path, composed] : [path];
}

const fileIn = Effect.fnUntraced(function* (opened: Opened, { tree }: CommitNode) {
  for (const path of pathsOf(opened)) {
    const entry = yield* opened.graph.entryAt(tree, path);
    if (entry) return { path, entry };
  }
  return undefined;
});

const readFrom = Effect.fnUntraced(function* (opened: Opened, id: ObjectId) {
  const commit = yield* commitOf(opened, id);
  const { entry } = (yield* fileIn(opened, commit)) ?? (yield* noBase("not-in-version"));
  if (entry.kind !== "file") return yield* noBase("not-a-file");
  const { type, content } = yield* opened.graph.read(entry.id);
  if (type !== "blob") return yield* noBase("damaged");
  const { text, bom } = yield* decode(content);
  const attributes = yield* attributesFor(opened);
  const lineEnds = lineEndsOf(text, attributes, opened.settings);
  const conversions = conversionsOf(text, attributes);
  return {
    text,
    bom,
    lineEnds,
    conversions,
    replaced: opened.graph.replaced,
    commit: yield* commit.described,
    named: id,
  };
});

const attributesFor = Effect.fnUntraced(function* ({ directories, path, git, settings }: Opened) {
  const files = yield* Effect.forEach(directories, (handle, depth) =>
    Effect.map(readFile(handle, ".gitattributes"), (text = "") => ({
      directory: path.slice(0, depth).join("/"),
      text,
    })),
  );
  const own = { directory: "", text: (yield* readFile(git, "info/attributes")) ?? "" };
  return attributesOf(path.join("/"), [...files, own], settings.ignoreCase);
});

function digest(parts: readonly string[]) {
  return Effect.promise(() => sha1(new TextEncoder().encode(JSON.stringify(parts))));
}

const historyFrom = Effect.fnUntraced(function* (opened: Opened, start: CommitNode) {
  const { histories, git, path } = opened;
  const cut = yield* readShallow(git);
  const key = yield* digest([opened.key, start.id, ...cut]);
  const known = histories.get(key);
  if (known) return known;
  const inStart = yield* fileIn(opened, start);
  const history = new History(start, {
    key,
    path: inStart?.path ?? path,
    shallow: new Set(cut),
  });
  const [oldest] = histories.keys();
  if (histories.size >= MAX_HISTORIES && oldest !== undefined) histories.delete(oldest);
  histories.set(key, history);
  return history;
});
