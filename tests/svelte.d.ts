/** `svelte-check` reads the components. The tests use only what a feature has beside them. */
declare module "*.svelte" {
  import type { Component } from "svelte";

  const component: Component;
  export default component;
}
