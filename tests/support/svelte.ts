import { plugin, Transpiler } from "bun";
import { compile, compileModule } from "svelte/compiler";

/** Bun does not know the runes and the components. The tests of a state draw nothing. */
plugin({
  name: "svelte",
  setup(build) {
    const transpiler = new Transpiler({ loader: "ts" });
    build.onLoad({ filter: /\.svelte\.[jt]s$/u }, async ({ path }) => {
      const source = await Bun.file(path).text();
      const code = path.endsWith(".ts") ? transpiler.transformSync(source) : source;
      return { contents: compileModule(code, { filename: path }).js.code, loader: "js" };
    });
    build.onLoad({ filter: /\.svelte$/u }, async ({ path }) => {
      const source = await Bun.file(path).text();
      const { js } = compile(source, { filename: path, runes: true, css: "external" });
      return { contents: js.code, loader: "js" };
    });
  },
});
