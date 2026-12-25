// Runs before the first paint, so that a chosen theme does not show late. A browser that refuses the
// storage throws in the promise, and then the page has no chosen theme.
new Promise((resolve) => resolve(localStorage.getItem("theme")))
  .then(
    (theme) =>
      typeof theme === "string" && document.documentElement.setAttribute("data-theme", theme),
  )
  .catch(() => undefined);
