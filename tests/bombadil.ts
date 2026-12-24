import { always } from "@antithesishq/bombadil";
import { actions, extract } from "@antithesishq/bombadil/browser";

// Fails on an uncaught error, an unhandled rejection, a logged error, or a page error status.
export * from "@antithesishq/bombadil/browser/defaults";

// Bombadil stops with an error when no action is possible, as on a page without controls.
export const idle = actions(() => ["Reload", "Wait"]);

// The defaults check only the page's own status. A status of 0 is a network failure.
const failedRequests = extract(({ window }) =>
  window.performance
    .getEntriesByType("resource")
    .filter((entry) => entry instanceof PerformanceResourceTiming)
    .filter(({ responseStatus }) => responseStatus === 0 || responseStatus >= 400)
    .map(({ name }) => name),
);

export const noFailedRequests = always(() => failedRequests.current.length === 0);
