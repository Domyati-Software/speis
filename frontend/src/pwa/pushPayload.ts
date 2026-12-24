/** What the server sends, as `notifications/push.py` `Push`. */
export type Push = {
  title: string;
  body: string;
  url: string;
  tag: string;
  badge?: number | null;
  /** When the push stops being worth showing, such as the check's window closing. */
  deadline?: string | null;
};

/** Whether the push arrived after its deadline, when the push service held it too long. */
export function arrivedLate(push: Push, now: number = Date.now()): boolean {
  if (!push.deadline) return false;
  const deadline = Date.parse(push.deadline);
  return !Number.isNaN(deadline) && now >= deadline;
}
