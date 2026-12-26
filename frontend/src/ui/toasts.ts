import type { CommandResult } from "../data/speis";
import { type Change, createChanges, givenUp, type Line, type Name } from "./changes";

export type Toast = {
  id: number;
  /** Counts the server's answers that changed it. Each one starts its time again. */
  round: number;
  message?: string;
  /** Changes and how they stand, after the message. They are put into words when it is shown. */
  lines?: readonly Line[];
  /** An error is red with a warning sign, so a failure never looks like a success. */
  tone?: "success" | "error";
  /** Why the server rejected the command this toast is about, null when it gave no reason. */
  rejected?: CommandResult["reason"];
  commandId?: string;
  onSaving?: (saving: NonNullable<CommandResult["saving"]>) => string;
  undo?: () => void;
  restock?: { commandId: string; name: string; stop: () => void }[];
  stop?: () => void;
  /** Sent in the same step in which the toast goes, so there is never an undo for a change that is
   * on its way. */
  change?: Change;
  /** It is about to be shown on the page that the app goes to now, so that it need not move. It is
   * the current toast from the start: what comes meanwhile takes its place. */
  forNextPage?: boolean;
};

/** How long a toast waits for the next page. That can be slow, and it may never come. */
const NEXT_PAGE_MS = 1000;

type Content = Omit<Toast, "id" | "round">;
export type NewToast = Omit<Content, "message" | "lines"> & { message: string };

/**
 * Signing out, which belongs to the session and not to the button that began it. While "saving" it
 * waits for every change on its way, also for one that starts meanwhile. While "ending" the server
 * ends the session, and a change that starts is turned down at once.
 */
export type SigningOut = "saving" | "ending" | null;

/** The one toast, on the screen or about to be, the changes that toasts have sent, and signing out,
 * which waits for them. `arrived` says whether the server has every stock command of this page, and
 * `nextPage` resolves once the app has gone to another one. */
export function createToasts(
  arrived = () => true,
  nextPage: () => Promise<void> = () => Promise.resolve(),
) {
  let current: Toast | null = null;
  let lastId = 0;
  let signingOut: SigningOut = null;
  /** What was not saved since signing out began. Its message tells it. */
  let unsaved: Line[] = [];
  /** The server rejected a stock command since then. The error on the screen says why. */
  let rejected = false;
  const readers = new Set<() => void>();
  const tooLate = () => signingOut === "ending";
  const changes = createChanges(tell, tooLate);

  function emit() {
    for (const read of readers) read();
  }
  function set(next: Toast | null) {
    current = next;
    emit();
  }
  /** The next one takes its place, and its change is sent. */
  function replace(next: Toast | null) {
    const change = current?.change;
    set(next);
    if (change) void changes.send(change);
  }
  function put(next: Content) {
    lastId += 1;
    const id = lastId;
    replace({ undo: next.change?.undo, ...next, id, round: 0 });
    if (!next.forNextPage) return;
    const late = new Promise((resolve) => setTimeout(resolve, NEXT_PAGE_MS));
    void Promise.race([nextPage(), late]).then(() => {
      if (current?.id === id) set({ ...current, forNextPage: false });
    });
  }
  const dismiss = () => replace(null);

  /** A message that names the change follows it. Otherwise one that was not saved is news. */
  function tell(line: Line) {
    const lines = current?.lines ?? [];
    const named = lines.some(({ change }) => change === line.change);
    if (!named && line.state.kind === "saved") return;
    if (!named && signingOut === "saving") return void unsaved.push(line);
    const next = named
      ? lines.map((old) => (old.change === line.change ? line : old))
      : [...lines, line];
    if (current?.lines) set({ ...current, lines: next, round: current.round + 1 });
    else put({ tone: "error", lines: next });
  }

  /** Undone while the server ends the session. Nothing is taken back, so the page keeps showing it. */
  function notUndone(what: Name) {
    tell({ change: { what }, state: { kind: arrived() ? "stays" : "not_undone" } });
  }

  return {
    subscribe(read: () => void) {
      readers.add(read);
      return () => void readers.delete(read);
    },
    current: () => current,
    show(next: NewToast) {
      if (next.rejected !== undefined && signingOut === "saving") rejected = true;
      // Turned down, it is taken back at once and never offers an undo.
      if (next.change && tooLate()) void changes.send(next.change);
      else put(next);
    },
    dismiss,
    /** It stays the same toast with the same undo button: a finger may be down on it right now. */
    update(answer: Pick<Toast, "message" | "stop" | "tone">) {
      if (current) set({ ...current, ...answer, round: current.round + 1 });
    },
    /** The time can run out just before the page shows it. The change is sent then. */
    undo(id: number) {
      if (current?.id !== id) return;
      const { undo, message = "" } = current;
      set(null);
      if (tooLate()) notUndone(() => message);
      else undo?.();
    },
    /** Takes away the toast about a command that something else has undone. */
    dismissCommand(commandId: string) {
      if (current?.commandId === commandId) set(null);
    },
    /** Sends a change that nobody can undo, and says how it ended unless it was saved. */
    send: changes.send,
    /** A stock command that started too late. It was never shown, so nothing is taken back. */
    turnDown(what: Name) {
      tell({ change: { what }, state: { kind: "too_late" } });
    },
    notUndone,

    signingOut: () => signingOut,
    setSigningOut(next: SigningOut) {
      signingOut = next;
      emit();
    },
    /**
     * Ends the toast now, as its time would, and waits until nothing is on its way any more,
     * `gaveUp` at the longest. `sendRest` sends the stock commands that wait on this phone.
     * Answers with the changes that are not saved, or not yet, and whether the server rejected a
     * stock command.
     */
    async settle(gaveUp: AbortSignal, sendRest: () => Promise<unknown>) {
      unsaved = [];
      rejected = false;
      dismiss();
      do {
        await Promise.race([changes.over(), givenUp(gaveUp)]);
        await Promise.race([sendRest(), givenUp(gaveUp)]);
        if (current?.change) dismiss();
      } while (changes.running().length > 0 && !gaveUp.aborted);
      return { lines: [...unsaved, ...changes.running()], rejected };
    },
    /** Says why the person is still signed in, before the error that is on the screen. */
    stay({ message, lines = [] }: { message: string; lines?: readonly Line[] }) {
      const error = current?.tone === "error" ? current : undefined;
      put({
        tone: "error",
        message: error?.message ? `${message} ${error.message}` : message,
        lines: [...(error?.lines ?? []), ...lines],
      });
    },
  };
}

export type Toasts = ReturnType<typeof createToasts>;
