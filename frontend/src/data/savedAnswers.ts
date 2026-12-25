import type { Query, QueryClient } from "@tanstack/react-query";
import type { PersistedClient } from "@tanstack/react-query-persist-client";
import type { Me } from "../ui/model";
import { ApiError, isRefusal } from "./api";
import { householdOf, keys } from "./sync";

type Saved = PersistedClient["clientState"]["queries"][number];

const refusedBy = (error: unknown) => error instanceof ApiError && isRefusal(error.status);

/**
 * This answer is shown, but the last request for it failed for good without a refusal. One that never
 * arrived does not count: its screen offers a retry, which asking again would take away.
 */
export const outdated = ({ state }: Query) =>
  state.data !== undefined &&
  state.status === "error" &&
  state.fetchStatus === "idle" &&
  !refusedBy(state.error);

/**
 * Decides which answers the device keeps. An answer stays until a newer one replaces it or the
 * server refuses it. A request that fails in any other way says nothing about the answer.
 *
 * Every tab saves to the same copy. Each answer is saved with the time it arrived from the server,
 * so a tab that heard nothing for a while cannot undo what another tab has learned since.
 */
export function createSavedAnswers(client: QueryClient) {
  const arrived = new Map<string, number>();
  const refused = new Map<string, number>();

  client.getQueryCache().subscribe((event) => {
    const { queryHash, state } = event.query;
    if (event.type === "added") arrived.set(queryHash, state.dataUpdatedAt);
    if (event.type !== "updated") return;
    const { action } = event;
    if ((action.type === "failed" || action.type === "error") && refusedBy(action.error)) {
      refused.set(queryHash, Date.now());
    }
    // A change made on this device, such as a setting shown before the server has it, keeps the
    // time of the answer it changes. `sync` states the time when it sets an answer by hand.
    if (action.type === "success" && (!action.manual || action.dataUpdatedAt !== undefined)) {
      arrived.set(queryHash, state.dataUpdatedAt);
      refused.delete(queryHash);
    }
  });

  return {
    keeps: (query: Query) => query.state.data != null && !refused.has(query.queryHash),

    /** What the device holds after this tab saves `own` over `saved`. */
    merge(saved: PersistedClient | undefined, own: PersistedClient): PersistedClient {
      const now = Date.now();
      // A time from the future was noted before the device's clock was corrected. It counts as old,
      // or no fresh answer could replace that one.
      const past = (time = 0) => (time > now ? 0 : time);
      const known = saved?.buster === own.buster ? saved : undefined;
      const savedAt = past(known?.timestamp);

      const answers = new Map<string, Saved>();
      for (const answer of known?.clientState.queries ?? []) {
        const refusedAt = refused.get(answer.queryHash);
        if (refusedAt === undefined || past(answer.state.dataUpdatedAt) > refusedAt) {
          answers.set(answer.queryHash, answer);
        }
      }
      const others = new Set(answers.keys());
      for (const answer of own.clientState.queries) {
        const { queryHash, state } = answer;
        const dataUpdatedAt = past(arrived.get(queryHash));
        const other = answers.get(queryHash);
        // An answer that is no longer there was removed by another tab, unless it arrived later.
        if (dataUpdatedAt < (other ? past(other.state.dataUpdatedAt) : savedAt)) continue;
        answers.set(queryHash, { ...answer, state: { ...state, dataUpdatedAt } });
        others.delete(queryHash);
      }
      // This tab may have learned that the person left a household another tab saved.
      const me = [...answers.values()].find(({ queryKey }) => queryKey[0] === keys.me[0]);
      const households = (me?.state.data as Me | undefined)?.households;
      for (const hash of others) {
        const id = householdOf(answers.get(hash)?.queryKey ?? []);
        if (id && households && !households.some((h) => h.id === id)) answers.delete(hash);
      }
      return {
        ...own,
        timestamp: Math.max(savedAt, own.timestamp),
        clientState: { ...own.clientState, queries: [...answers.values()] },
      };
    },
  };
}
