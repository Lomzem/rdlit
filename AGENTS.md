## Project Rules

| Rule                                                                  | Enforced by                                                                                   | Needs judgment                                              |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Explanatory text, prose, or copy are **banned** from the UI.          | `rdlit/no-explanatory-text`                                                                   | Text from a variable, an unlisted prop, or `src/lib/ui`     |
| Subtitles and subheadings are **banned** from the UI.                 | `rdlit/no-subtitle`                                                                           | A label, heading, or `<div>` text used as a subtitle        |
| You **must** structure the project to have one directory per feature. | `rdlit/feature-placement`, `rdlit/thin-route`                                                 | Whether code in `src/lib` is shared or belongs to a feature |
| You **must** structure the project to have **deep modules**.          | `rdlit/feature-boundary`: `index.ts` is the only entry to a feature                           | Whether that entry is small for what it hides               |
| A Worker **must** reach no network.                                   | `rdlit/worker-file`, `static/_headers`, `scripts/check-workers.ts`, `tests/*/privacy.spec.ts` | Whether the page sends a Worker only what it needs          |
