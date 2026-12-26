import type { TFunction } from "i18next";
import type { Outcome } from "../data/outcome";
import type { Deferred } from "../data/unsaved";

/** Names a change in a message. It is put into words when it is shown, as the language can change
 * before that. */
export type Name = (t: TFunction) => string;

/** What a message says of a change: its name, and what else is true once nobody knows how it ended. */
type Words = { what: Name; lost?: Name };

/** A change that something else sends, now or once nobody can undo it any more. */
export type Change = Deferred & Words;

/** How a change stands while a message names it. */
export type State =
  | Outcome
  /** Its request is still on its way, so it can still be saved. */
  | { kind: "running" }
  /** It was not sent, because the server was already ending the session. */
  | { kind: "too_late" }
  /** For the same reason it was not undone. The server has it, so it stays. */
  | { kind: "stays" }
  /** It was not undone either, and nobody knows yet whether the server has it. */
  | { kind: "not_undone" };

/** One change in a message, which follows it until it has ended. */
export type Line = { change: Words; state: State };

/** For a form whose second try would do something else, such as make a second place. It is done once
 * its change may be saved. An edit is the same when it is sent again, so its form keeps what was
 * typed until it is `saved`. */
export const mayBeSaved = ({ kind }: State) => kind === "saved" || kind === "unknown";

/** Settles once `signal` has given up. */
export const givenUp = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

/** The changes on their way to the server. `tell` hears how each ended. None starts while it is
 * `tooLate`. */
export function createChanges(tell: (line: Line) => void, tooLate: () => boolean) {
  const requests = new Map<Change, Promise<Outcome>>();
  return {
    /** Sends a change in this same step. */
    async send(change: Change): Promise<State> {
      if (tooLate()) {
        const state = { kind: "too_late" } as const;
        change.undo();
        tell({ change, state });
        return state;
      }
      const request = change.save();
      requests.set(change, request);
      const state = await request;
      requests.delete(change);
      tell({ change, state });
      return state;
    },
    running: (): Line[] =>
      [...requests.keys()].map((change) => ({ change, state: { kind: "running" } })),
    /** Settles once those that are on their way now are over. */
    over: () => Promise.all(requests.values()),
  };
}
