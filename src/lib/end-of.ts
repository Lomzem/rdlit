import { Cause, Effect, Fiber } from "effect";

/** What came of the work, or nothing if it was stopped. */
export function endOf<A>(work: Fiber.Fiber<A>): Promise<A | undefined> {
  return Effect.runPromise(
    Effect.catchCause(Fiber.join(work), (cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.succeed(undefined) : Effect.failCause(cause),
    ),
  );
}
