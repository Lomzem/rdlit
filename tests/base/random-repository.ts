import { Git, randomFrom } from "./git.ts";

const PATHS = ["rtl/régs.rdl", "rtl/b.rdl", "a.rdl"] as const;
export const [RANDOM_FILE] = PATHS;
const SHAPES = ["loose", "packed", "deltas", "shallow", "detached"] as const;

interface Entry {
  readonly mode: string;
  readonly blob: string;
}
type Files = Readonly<Record<string, Entry>>;

/** A repository with a random graph. The same seed gives the same one. */
export function createRandomRepository(directory: string, seed: number, commits = 30) {
  const { below, pick } = randomFrom(seed);
  const source = Git.init(`${directory}-source`);
  const made: { id: string; files: Files }[] = [];

  const store = (text: string) =>
    source.bytes(["hash-object", "-w", "--stdin", "--no-filters"], text).toString().trim();
  const treeOf = (files: Files) => {
    const index = { GIT_INDEX_FILE: "random-index" };
    source.try(["read-tree", "--empty"], { env: index });
    const input = Object.entries(files)
      .map(([path, { mode, blob }]) => `${mode} ${blob}\t${path}\n`)
      .join("");
    source.try(["update-index", "--index-info"], { env: index, input });
    return source.try(["write-tree"], { env: index }).stdout.toString().trim();
  };
  const line = (index: number) => `reg r${index} @ ${below(1000)}; // größe ${below(9)}\n`;
  const base = Array.from({ length: 40 }, (_, index) => line(index));

  function change(files: Files, number: number): Files {
    const path = pick(PATHS);
    const entry = files[path];
    const action = below(10);
    if (entry && action === 0) {
      return Object.fromEntries(Object.entries(files).filter(([name]) => name !== path));
    }
    if (entry && action === 1) {
      return {
        ...files,
        [path]: { ...entry, mode: entry.mode === "100644" ? "100755" : "100644" },
      };
    }
    if (entry && action === 2) {
      const others = Object.entries(files).filter(([name]) => name !== path);
      return { ...Object.fromEntries(others), [pick(PATHS)]: entry };
    }
    base[below(base.length)] = line(number);
    // Some texts have no line break at the end, or come back later.
    const text = below(12) === 0 ? "same again" : base.join("");
    return { ...files, [path]: { mode: "100644", blob: store(text) } };
  }

  function commit(files: Files, parents: readonly string[], number: number) {
    const flags = parents.flatMap((id) => ["-p", id]);
    const message = `change ${number}: größe\n\nbody ${number}\n`;
    return source
      .bytes(["commit-tree", ...flags, treeOf(files)], message)
      .toString()
      .trim();
  }

  for (let number = 0; number < commits; number += 1) {
    source.time += pick([0, 0, 60, 3600, -120]);
    const latest = made.slice(-4);
    const [parent = made.at(-1)] = [latest[below(latest.length)]];
    const merged = parent && below(3) === 0 ? pick([made, latest])[below(4)] : undefined;
    const parents = [...new Set([parent?.id, merged?.id])].filter((id) => id !== undefined);
    // An evil merge has a text that no parent has.
    const start = merged && below(2) === 0 ? merged : parent;
    const files =
      merged && below(2) === 0 ? (start?.files ?? {}) : change(start?.files ?? {}, number);
    const id = commit(files, parents, number);
    made.push({ id, files });
    if (below(4) === 0) source.run("update-ref", `refs/heads/topic/${number}`, id);
    if (below(8) === 0) source.run("update-ref", `refs/tags/light-${number}`, id);
    if (below(8) === 0) {
      source.run("tag", "-a", "-m", "tag", `noted-${number}`, id);
      source.run("tag", "-a", "-m", "tag on tag", `nested-${number}`, `noted-${number}`);
    }
    if (below(12) === 0) source.run("gc", "-q", "--no-prune");
    if (below(12) === 0) source.run("pack-refs", "--all");
    source.run("update-ref", "refs/heads/main", id);
  }
  // Two commits of the same second, and a merge that has the text of neither.
  const last = made.slice(-1).map(({ id }) => id);
  const text = (name: string) => ({ [RANDOM_FILE]: { mode: "100644", blob: store(name) } });
  const sides = ["one side", "other side"].map((side, index) =>
    commit(text(side), last, commits + index),
  );
  const merge = commit(text("merged"), sides, commits + sides.length);
  source.run("update-ref", "refs/heads/main", merge);
  return finish(source, directory, SHAPES[seed % SHAPES.length]);
}

function finish(source: Git, directory: string, shape: (typeof SHAPES)[number] | undefined) {
  let git = source;
  if (shape === "shallow") {
    source.run(
      "clone",
      "-q",
      "-n",
      "--depth=2",
      "--no-single-branch",
      `file://${source.directory}`,
      directory,
    );
    git = new Git(directory);
  }
  if (shape === "packed") git.run("gc", "-q", "--no-prune");
  if (shape === "deltas") git.run("repack", "-adfq", "--depth=60", "--window=60");
  if (shape === "detached") git.run("update-ref", "--no-deref", "HEAD", "main~2");
  git.write(RANDOM_FILE, "the working file\n");
  return { git, shape };
}

export type Expected = { text: string } | { reason: "not-in-version" };

/** What git shows for the file in a version. */
export function shownBy(git: Git, version: string, file: string = RANDOM_FILE): Expected {
  const { status, stdout } = git.try(["cat-file", "blob", `${version}:${file}`]);
  return status === 0 ? { text: stdout.toString() } : { reason: "not-in-version" };
}

/** The commits of `git log` that still have the file. */
export function loggedBy(git: Git, version: string, file: string = RANDOM_FILE) {
  return git
    .run("log", "--format=%H%x00%ct%x00%B%x01", version, "--", file)
    .split("\u0001")
    .flatMap((entry) => {
      const [id = "", seconds = "", message = ""] = entry.trimStart().split("\0");
      if (id === "" || "reason" in shownBy(git, id, file)) return [];
      return [{ id, message: message.trim(), time: Number(seconds) * 1000 }];
    });
}

/** Every version of a repository, with what git shows for each. */
export function answersOf(git: Git, shape: string | undefined) {
  const refs = git.run("for-each-ref", "--format=%(refname)").split("\n");
  const commits = git.run("rev-list", "--all").split("\n");
  const short = commits.map((id) => git.run("rev-parse", "--short=4", id));
  const named = ["HEAD", ...refs].map((ref) => ({ ref }));
  const versions = [...named, ...[...commits, ...short].map((commit) => ({ commit }))];
  const nameOf = (version: (typeof versions)[number]) =>
    "ref" in version ? version.ref : version.commit;
  const below = (prefix: string) => refs.filter((ref) => ref.startsWith(prefix)).toSorted();
  return {
    versions,
    texts: versions.map((version) => shownBy(git, nameOf(version))),
    named,
    histories: named.map(({ ref }) => loggedBy(git, ref)),
    names: {
      branch: shape === "detached" ? undefined : "refs/heads/main",
      branches: below("refs/heads/"),
      remoteBranches: below("refs/remotes/"),
      tags: below("refs/tags/"),
    },
  };
}
