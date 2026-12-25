import type { Outcome } from "../data/outcome";
import type { Deferred } from "../data/unsaved";

/** A change that waits until nobody can undo it any more. `what` names it in a message. */
export type Change = Deferred & { what: string };

/** How a change stands while a message names it. */
export type State =
  | Outcome
  /** Its request is still on its way, so it can still be saved. */
  | { kind: "running" }
  /** It was not sent, because the server was already ending the session. */
  | { kind: "too_late" };

/** One change in a message, which follows it until it has ended. */
export type Line = { change: Change; state: State };

/** Why a request did not start: the server was already ending the session. */
export class TooLate extends Error {}

/** Settles once `signal` has given up. */
export const givenUp = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

/** The requests on their way that change something on the server. `tell` hears how each named change
 * ended. None starts while it is `tooLate`. */
export function createChanges(tell: (line: Line) => void, tooLate: () => boolean) {
  const requests = new Set<Promise<unknown>>();
  const running = new Set<Change>();

  function run<T>(request: () => Promise<T>): Promise<T> {
    if (tooLate()) return Promise.reject(new TooLate());
    const answer = request();
    const over = () => void requests.delete(done);
    const done = answer.then(over, over);
    requests.add(done);
    return answer;
  }

  return {
    /** Runs a request, which begins in this same step. */
    run,
    async send(change: Change): Promise<State> {
      if (tooLate()) {
        const state = { kind: "too_late" } as const;
        change.undo();
        tell({ change, state });
        return state;
      }
      return run(async () => {
        running.add(change);
        const state = await change.save();
        running.delete(change);
        tell({ change, state });
        return state;
      });
    },
    open: () => requests.size > 0,
    running: (): Line[] => [...running].map((change) => ({ change, state: { kind: "running" } })),
    /** Settles once those that are on their way now are over. */
    over: () => Promise.all(requests),
  };
}
