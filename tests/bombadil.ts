import { always, eventually } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

export * from "@antithesishq/bombadil/browser/defaults";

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
