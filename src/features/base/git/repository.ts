import { Effect } from "effect";
import { NoBase, type Reason } from "../errors.ts";
import { ObjectId, type Version, type Versions } from "../protocol.ts";
import { decode } from "../text.ts";
import { attributesOf } from "./attributes.ts";
import { isTrue, parseConfig, type Config } from "./config.ts";
import { Graph, type CommitNode } from "./graph.ts";
import { History } from "./history.ts";
import { lineEndsOf } from "./line-ends.ts";
import { locate, type Location } from "./locate.ts";
import { Objects } from "./objects.ts";
import { readFile, Refs } from "./refs.ts";

const PREFIX = /^[0-9a-f]{4,40}$/u;
const MAX_HISTORIES = 4;
/** https://git-scm.com/docs/repository-version#_version_1 */
const KNOWN_EXTENSIONS =
  /^extensions\.(?:noop|noop-v1|partialclone|preciousobjects|worktreeconfig|relativeworktrees|objectformat|refstorage)$/u;

interface Opened extends Location {
  readonly key: string;
  readonly config: Config;
  readonly refs: Refs;
  readonly objects: Objects;
  readonly graph: Graph;
  readonly histories: Map<ObjectId, History>;
}

function noBase(reason: Reason) {
  return new NoBase({ reason });
}

function refusalOf(config: Config): Reason | undefined {
  if ((config.get("extensions.objectformat") ?? "sha1").toLowerCase() !== "sha1") return "sha256";
  if ((config.get("extensions.refstorage") ?? "files").toLowerCase() !== "files") return "reftable";
  const version = Number(config.get("core.repositoryformatversion") ?? 0);
  const unknown = [...config.keys()].some(
    (key) => key.startsWith("extensions.") && !KNOWN_EXTENSIONS.test(key),
  );
  return version > 1 || (version === 1 && unknown) ? "unsupported-format" : undefined;
}

const readConfig = Effect.fnUntraced(function* (git: FileSystemDirectoryHandle) {
  const config = parseConfig((yield* readFile(git, "config")) ?? "");
  if (!isTrue(config.get("extensions.worktreeconfig"))) return config;
  const own = parseConfig((yield* readFile(git, "config.worktree")) ?? "");
  return new Map([...config, ...own]);
});

const replacementsOf = Effect.fnUntraced(function* (refs: Refs, config: Config) {
  const replacements = new Map<ObjectId, ObjectId>();
  if (!isTrue(config.get("core.usereplacerefs") ?? "true")) return replacements;
  for (const name of yield* refs.list("refs/replace")) {
    const id = yield* refs.resolve(name);
    const replaced = name.slice("refs/replace/".length);
    if (id !== undefined) replacements.set(ObjectId.make(replaced), id);
  }
  return replacements;
});

/** Answers the requests of one tab about one file. */
export class Repository {
  readonly #folder: FileSystemDirectoryHandle;
  readonly #file: FileSystemFileHandle;
  #opened: Opened | undefined;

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
    function* (this: Repository, version: Version, skip: number) {
      const opened = yield* this.#open;
      const id = yield* named(opened, version);
      const start = yield* commitOf(opened, id).pipe(whileNamed(opened, version, id));
      const history = yield* historyFrom(opened, start);
      return { start: start.id, ...(yield* history.partAfter(skip)) };
    },
  );

  get #open(): Effect.Effect<Opened, NoBase> {
    return Effect.gen({ self: this }, function* () {
      const location = yield* locate(this.#folder, this.#file);
      const config = yield* readConfig(location.git);
      const refusal = refusalOf(config);
      if (refusal !== undefined) return yield* noBase(refusal);
      const refs = new Refs(location.git);
      const replacements = yield* replacementsOf(refs, config);
      const key = JSON.stringify([location.path, [...replacements]]);
      const known = this.#opened;
      if (known?.key === key) return { ...known, ...location, config, refs };
      const objects = new Objects(location.git);
      const graph = new Graph(objects, replacements);
      const opened = { ...location, key, config, refs, objects, graph, histories: new Map() };
      this.#opened = opened;
      return opened;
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

function pathsOf({ path, config }: Opened) {
  // macOS can give a decomposed name for the composed one that git stores.
  const composed = path.map((name) => name.normalize("NFC"));
  return isTrue(config.get("core.precomposeunicode")) ? [path, composed] : [path];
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
  const { content } = yield* opened.graph.read(entry.id);
  const { text, bom } = yield* decode(content);
  const attributes = yield* attributesFor(opened);
  const lineEnds = lineEndsOf(text, attributes, opened.config);
  return { text, bom, lineEnds, commit: yield* commit.described, named: id };
});

const attributesFor = Effect.fnUntraced(function* ({ directories, path, git, config }: Opened) {
  const files = yield* Effect.forEach(directories, (handle, depth) =>
    Effect.map(readFile(handle, ".gitattributes"), (text = "") => ({
      directory: path.slice(0, depth).join("/"),
      text,
    })),
  );
  const own = { directory: "", text: (yield* readFile(git, "info/attributes")) ?? "" };
  return attributesOf(path.join("/"), [...files, own], isTrue(config.get("core.ignorecase")));
});

const historyFrom = Effect.fnUntraced(function* (opened: Opened, start: CommitNode) {
  const { graph, histories, git, path } = opened;
  const known = histories.get(start.id);
  if (known) return known;
  const shallow = new Set(((yield* readFile(git, "shallow")) ?? "").split("\n"));
  const inStart = yield* fileIn(opened, start);
  const history = new History(start, { graph, path: inStart?.path ?? path, shallow });
  const [oldest] = histories.keys();
  if (histories.size >= MAX_HISTORIES && oldest !== undefined) histories.delete(oldest);
  histories.set(start.id, history);
  return history;
});
