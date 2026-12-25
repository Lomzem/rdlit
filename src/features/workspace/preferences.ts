import { Effect } from "effect";

/** `static/theme.js` reads the theme too, before the first paint. */
type Preference = "theme" | "font";

/** The browser can refuse the storage. Then a choice lasts as long as the page. */
export function preference(name: Preference) {
  return Effect.runSync(
    Effect.orElseSucceed(
      Effect.try(() => localStorage.getItem(name)),
      () => null,
    ),
  );
}

/** Without a value, the page forgets the choice. */
export function prefer(name: Preference, value: string | undefined) {
  Effect.runSync(
    Effect.ignore(
      Effect.try(() => {
        if (value === undefined) localStorage.removeItem(name);
        else localStorage.setItem(name, value);
      }),
    ),
  );
}
