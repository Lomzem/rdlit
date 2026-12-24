const [port] = process.argv.slice(2);
const built = await Bun.build({
  entrypoints: [`${import.meta.dir}/harness.ts`],
  target: "browser",
  minify: true,
});
const [script] = built.outputs;
const PAGE = `<!doctype html><title>harness</title><script type="module" src="/harness.js"></script>`;

Bun.serve({
  hostname: "127.0.0.1",
  port: Number(port),
  routes: {
    "/harness.js": () => new Response(script, { headers: { "content-type": "text/javascript" } }),
    "/": () => new Response(PAGE, { headers: { "content-type": "text/html" } }),
  },
});
