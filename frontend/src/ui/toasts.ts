import type { Outcome } from "../data/outcome";
import type { CommandResult } from "../data/speis";
import type { Ended } from "./changeWords";
import { type Change, sentChanges } from "./sentChanges";

export type Toast = {
  id: number;
  /** Counts the server's answers that changed it. Each one starts its time again. */
  round: number;
  /** What it says, or how changes ended. Those are put into words when it is shown. */
  message: string | readonly Ended[];
  /** An error is red with a warning sign, so a failure never looks like a success. */
  tone?: "success" | "error";
  /** Why the server rejected the command this toast is about. */
  rejected?: CommandResult["reason"];
  commandId?: string;
  onSaving?: (saving: NonNullable<CommandResult["saving"]>) => string;
  undo?: () => void;
  restock?: { commandId: string; name: string; stop: () => void }[];
  stop?: () => void;
  /** Sent in the same step in which the toast goes, so there is never an undo for a change that is
   * on its way. */
  change?: Change;
};

export type NewToast = Omit<Toast, "id" | "round">;

/** The one toast on the screen, and the changes that earlier ones have sent. */
export function createToasts() {
  let current: Toast | null = null;
  let lastId = 0;
  const readers = new Set<() => void>();
  const changes = sentChanges((last) => {
    const before = current && typeof current.message !== "string" ? current.message : [];
    show({ tone: "error", message: [...before, last] });
  });

  function set(next: Toast | null) {
    current = next;
    for (const read of readers) read();
  }
  /** The next one takes its place, and its change is sent. */
  function replace(next: Toast | null) {
    const change = current?.change;
    set(next);
    if (change) void changes.send(change);
  }
  function show(next: NewToast) {
    lastId += 1;
    replace({ ...next, id: lastId, round: 0 });
  }
  const dismiss = () => replace(null);

  return {
    subscribe(read: () => void) {
      readers.add(read);
      return () => void readers.delete(read);
    },
    current: () => current,
    show,
    dismiss,
    /** It stays the same toast with the same undo button: a finger may be down on it right now. */
    update(answer: Pick<Toast, "message" | "stop" | "tone">) {
      if (current) set({ ...current, ...answer, round: current.round + 1 });
    },
    /** The time can run out just before the page shows it. The change is sent then. */
    undo(id: number) {
      if (current?.id !== id) return;
      const { undo } = current;
      set(null);
      undo?.();
    },
    /** Takes away the toast about a command that something else has undone. */
    dismissCommand(commandId: string) {
      if (current?.commandId === commandId) set(null);
    },
    /** Sends a change that nobody can undo, and says how it ended unless it was saved. */
    send: (change: Change): Promise<Outcome> => changes.send(change),
    /** Ends the toast now, as its time would, and answers with the changes that were not saved. It
     * waits for those on their way until `gaveUp`. The caller says how these ended. */
    end(gaveUp: AbortSignal): Promise<Ended[]> {
      dismiss();
      return changes.collect(gaveUp);
    },
  };
}

export type Toasts = ReturnType<typeof createToasts>;
