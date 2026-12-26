import { YAML } from "bun";
import { Schema } from "effect";

const Check = Schema.Struct({
  strategy: Schema.Struct({
    matrix: Schema.Struct({ check: Schema.NonEmptyArray(Schema.String) }),
  }),
});
const Workflow = Schema.Struct({ jobs: Schema.Record(Schema.String, Check) });

/** The checks that a workflow runs, one in each job. */
export async function checksOf(name: string) {
  const file = await Bun.file(`${import.meta.dir}/../.github/workflows/${name}.yml`).text();
  const { jobs } = Schema.decodeUnknownSync(Workflow)(YAML.parse(file));
  return Object.values(jobs).flatMap(({ strategy }) => strategy.matrix.check);
}
