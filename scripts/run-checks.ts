import { YAML } from "bun";
import { Schema } from "effect";

const Check = Schema.Struct({
  strategy: Schema.Struct({
    matrix: Schema.Struct({ check: Schema.NonEmptyArray(Schema.String) }),
  }),
});
const Workflow = Schema.Struct({ jobs: Schema.Record(Schema.String, Check) });

const [name = "", order = ""] = process.argv.slice(2);
const file = await Bun.file(`${import.meta.dir}/../.github/workflows/${name}.yml`).text();
const { jobs } = Schema.decodeUnknownSync(Workflow)(YAML.parse(file));
const checks = Object.values(jobs).flatMap(({ strategy }) => strategy.matrix.check);

const { exitCode } = Bun.spawnSync(["bun", "run", order, "--no-exit-on-error", ...checks], {
  stdio: ["inherit", "inherit", "inherit"],
});
process.exitCode = exitCode ?? 1;
