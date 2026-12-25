import { always, eventually } from "@antithesishq/bombadil";
import { extract, weighted } from "@antithesishq/bombadil/browser";
import { defaultActions } from "@antithesishq/bombadil/browser/defaults";
import { viewports, waitOnce } from "@antithesishq/bombadil/browser/defaults/actions";

export * from "@antithesishq/bombadil/browser/defaults/properties";

const failedRequests = extract(({ window }) =>
  window.performance
    .getEntriesByType("resource")
    .filter((entry) => entry instanceof PerformanceResourceTiming)
    .filter(({ responseStatus }) => responseStatus === 0 || responseStatus >= 400)
    .map(({ name }) => name),
);

export const noFailedRequests = always(() => failedRequests.current.length === 0);

const kitStarted = extract(({ document }) => document.getElementById("svelte-announcer") !== null);

export const appStarts = always(eventually(() => kitStarted.current).within(5, "seconds"));

/** Before the start, the page has no buttons. Without a wait, most actions would be reloads. */
export const actions = weighted([
  [1, waitOnce],
  [1, viewports],
  [100, defaultActions.when(kitStarted)],
]);
