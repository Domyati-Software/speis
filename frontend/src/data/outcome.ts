import { ApiError } from "./api";

/** How a change ended that someone could undo for a while: what this phone knows, and no more. */
export type Outcome =
  /** The server answered yes. */
  | { kind: "saved" }
  /** The phone was offline, so the change never left it. */
  | { kind: "not_sent" }
  /** The server answered no. */
  | { kind: "refused"; detail: string | null }
  /** It left, and no answer says how it ended. It may be saved, or still be. */
  | { kind: "unknown" };

/**
 * Whether the server turned the change down. A 5xx does not say so: a proxy answers for a server
 * that may be done with it. Neither does a 404: a browser sends a request again when an open
 * connection breaks, and the second one then finds nothing left to remove.
 */
const isNo = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.status < 500 && error.status !== 404;

export async function outcomeOf(request: () => Promise<unknown>): Promise<Outcome> {
  if (!navigator.onLine) return { kind: "not_sent" };
  try {
    await request();
    return { kind: "saved" };
  } catch (error) {
    return isNo(error) ? { kind: "refused", detail: error.detail } : { kind: "unknown" };
  }
}
