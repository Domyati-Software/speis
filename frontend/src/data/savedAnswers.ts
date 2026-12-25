import type { Query } from "@tanstack/react-query";
import { ApiError } from "./api";

/** The person may not have this answer, for example after they left the household. */
const isRefusal = (error: unknown) =>
  error instanceof ApiError && [401, 403, 404].includes(error.status);

/** Tells which answers the device keeps. An answer stays until a newer one replaces it or the
 * server refuses it. A request that fails in any other way says nothing about the answer. */
export function createSavedAnswers() {
  const refused = new WeakMap<Query, number>();
  return (query: Query) => {
    const { data, dataUpdateCount, fetchFailureReason } = query.state;
    if (isRefusal(fetchFailureReason)) refused.set(query, dataUpdateCount);
    return data != null && refused.get(query) !== dataUpdateCount;
  };
}
