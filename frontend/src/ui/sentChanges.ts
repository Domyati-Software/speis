import type { Outcome } from "../data/outcome";
import type { Ended } from "./changeWords";

/** A change that waits until nobody can undo it any more. */
export type Change = {
  /** Its name in a message about how it ended. */
  what: string;
  save: () => Promise<Outcome>;
};

type Kinds = readonly Outcome["kind"][];
const NOT_SAVED: Kinds = ["not_sent", "refused", "unknown"];

/** A change on its way. `news` are the ends that nobody has told yet, or is about to tell. */
type Sent = { what: string; outcome: Promise<Outcome>; news: Kinds };

/** Settles once `signal` has given up. */
export const givenUp = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

/** The changes on their way to the server. `tell` hears of each that was not saved. */
export function sentChanges(tell: (ended: Ended) => void) {
  const open = new Set<Sent>();
  return {
    async send({ what, save }: Change): Promise<Outcome> {
      const sent: Sent = { what, outcome: save(), news: NOT_SAVED };
      open.add(sent);
      const outcome = await sent.outcome;
      open.delete(sent);
      if (sent.news.includes(outcome.kind)) tell({ what, outcome });
      return outcome;
    },
    /** Waits for the open ones, `gaveUp` at the longest, and answers with those not saved. The
     * caller tells these. That one is not known is told then, so only a no is news after it: the
     * screen shows the rest. */
    async collect(gaveUp: AbortSignal): Promise<Ended[]> {
      const ended = [...open].map(async (sent): Promise<Ended> => {
        sent.news = [];
        const late = givenUp(gaveUp).then((): Outcome => {
          sent.news = ["refused"];
          return { kind: "unknown" };
        });
        return { what: sent.what, outcome: await Promise.race([sent.outcome, late]) };
      });
      return (await Promise.all(ended)).filter(({ outcome }) => outcome.kind !== "saved");
    },
  };
}
