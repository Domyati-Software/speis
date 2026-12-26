import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Outcome } from "../data/outcome";
import { createI18n } from "../i18n";
import type { Change } from "./changes";
import { createToasts } from "./toasts";

const refused: Outcome = { kind: "refused", detail: null };
const unknown: Outcome = { kind: "unknown" };
const saved: Outcome = { kind: "saved" };
const running = { kind: "running" };

/** A change whose end the test decides. */
function change(what: string) {
  let end = (_: Outcome) => {};
  const save = vi.fn(
    () =>
      new Promise<Outcome>((resolve) => {
        end = resolve;
      }),
  );
  return {
    name: what,
    what: () => what,
    save,
    undo: vi.fn(),
    end: (outcome: Outcome) => end(outcome),
  };
}
const settled = () => new Promise((resolve) => setTimeout(resolve));
const noRest = async () => {};
const never = new AbortController().signal;

const { t } = createI18n("de");
const nameOf = (change: Pick<Change, "what">) => change.what(t);

/** What the toast says of each change. */
const linesOf = (toasts: ReturnType<typeof createToasts>) =>
  toasts.current()?.lines?.map(({ change, state }) => [nameOf(change), state]);

describe("createToasts", () => {
  test("a change is sent once its toast is replaced or goes, and not when it is undone", () => {
    const toasts = createToasts();
    const [replaced, gone, undone] = [change("A"), change("B"), change("C")];
    toasts.show({ message: "A", change: replaced });
    toasts.show({ message: "B", change: gone });
    expect(replaced.save).toHaveBeenCalledOnce();
    expect(gone.save).not.toHaveBeenCalled();
    toasts.dismiss();
    expect(gone.save).toHaveBeenCalledOnce();

    toasts.show({ message: "C", change: undone });
    toasts.undo(toasts.current()?.id ?? 0);
    toasts.dismiss();
    expect(undone.undo).toHaveBeenCalledOnce();
    expect(undone.save).not.toHaveBeenCalled();
  });

  test("undo of a toast that is gone does nothing", () => {
    const toasts = createToasts();
    const a = change("A");
    toasts.show({ message: "A", change: a });
    const id = toasts.current()?.id ?? 0;
    toasts.dismiss();
    toasts.undo(id);
    expect(a.undo).not.toHaveBeenCalled();
  });

  test("two changes that fail are told in one toast, and a saved one says nothing", async () => {
    const toasts = createToasts();
    const [a, b, c] = [change("A"), change("B"), change("C")];
    for (const sent of [a, b, c]) void toasts.send(sent);
    a.end(refused);
    b.end(saved);
    await settled();
    c.end(unknown);
    await settled();
    expect(linesOf(toasts)).toEqual([
      ["A", refused],
      ["C", unknown],
    ]);
  });
});

describe("a toast for the next page", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Shows one. `arrive` brings the page it is for. */
  function onTheWay() {
    let arrive = () => {};
    const toasts = createToasts(
      () => true,
      () =>
        new Promise((resolve) => {
          arrive = resolve;
        }),
    );
    const undo = vi.fn();
    toasts.show({ message: "Cooked", undo, forNextPage: true });
    return {
      toasts,
      undo,
      arrive: () => {
        arrive();
        return vi.advanceTimersByTimeAsync(0);
      },
    };
  }

  test.each(["arrives", "never comes"])("gives way to a refusal, and its page %s", async (page) => {
    const { toasts, undo, arrive } = onTheWay();
    toasts.show({ message: "Refused", tone: "error", rejected: null });
    const refusal = toasts.current();
    if (page === "arrives") await arrive();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(toasts.current()).toBe(refusal);
    toasts.undo(refusal?.id ?? 0);
    expect(undo).not.toHaveBeenCalled();
  });

  test("is there with its page, and with what the server answered meanwhile", async () => {
    const { toasts, arrive } = onTheWay();
    toasts.update({ message: "Cooked, saved 2 €" });
    await vi.advanceTimersByTimeAsync(500);
    expect(toasts.current()).toMatchObject({ forNextPage: true });
    await arrive();
    expect(toasts.current()).toMatchObject({ forNextPage: false, message: "Cooked, saved 2 €" });
  });

  test("is there after a second when no page comes, and can be undone", async () => {
    const { toasts, undo } = onTheWay();
    await vi.advanceTimersByTimeAsync(999);
    expect(toasts.current()).toMatchObject({ forNextPage: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(toasts.current()).toMatchObject({ forNextPage: false });
    toasts.undo(toasts.current()?.id ?? 0);
    expect(undo).toHaveBeenCalledOnce();
  });

  test("goes when signing out ends it, and its change is sent", async () => {
    const { toasts, arrive } = onTheWay();
    const a = change("A");
    toasts.show({ message: "A", change: a, forNextPage: true });
    toasts.dismiss();
    expect(a.save).toHaveBeenCalledOnce();
    await arrive();
    expect(toasts.current()).toBeNull();
  });
});

describe("signing out", () => {
  function leaving() {
    const toasts = createToasts();
    toasts.setSigningOut("saving");
    return toasts;
  }

  test("waits for a change that starts meanwhile, also behind its undo, and tells none", async () => {
    const toasts = leaving();
    const [first, second, third] = [change("A"), change("B"), change("C")];
    void toasts.send(first);
    const over = vi.fn();
    const waited = toasts.settle(never, noRest).then((answer) => {
      over();
      return answer;
    });
    void toasts.send(second);
    toasts.show({ message: "C", change: third });
    first.end(refused);
    second.end(saved);
    await settled();
    // Its undo has had its time, as signing out ends every toast.
    expect(toasts.current()).toBeNull();
    expect(third.save).toHaveBeenCalledOnce();
    expect(over).not.toHaveBeenCalled();
    third.end(unknown);
    const { lines } = await waited;
    expect(lines.map(({ change, state }) => [nameOf(change), state])).toEqual([
      ["A", refused],
      ["C", unknown],
    ]);
    expect(toasts.current()).toBeNull();
  });

  test("names what is still on its way when it gives up, and each line follows its change", async () => {
    const toasts = leaving();
    const [a, b, c] = [change("A"), change("B"), change("C")];
    for (const sent of [a, b, c]) void toasts.send(sent);
    const patience = new AbortController();
    const waited = toasts.settle(patience.signal, noRest);
    patience.abort();
    const { lines } = await waited;
    toasts.setSigningOut(null);
    toasts.stay({ message: "Still signed in.", lines });
    expect(linesOf(toasts)).toEqual([
      ["A", running],
      ["B", running],
      ["C", running],
    ]);

    const id = toasts.current()?.id;
    a.end(saved);
    b.end(refused);
    await settled();
    expect(linesOf(toasts)).toEqual([
      ["A", saved],
      ["B", refused],
      ["C", running],
    ]);
    expect(toasts.current()).toMatchObject({ id, message: "Still signed in." });

    // Once its message is gone, only what went wrong is news.
    toasts.dismiss();
    c.end(unknown);
    await settled();
    expect(linesOf(toasts)).toEqual([["C", unknown]]);
  });

  test("knows when the server rejected a stock command, whose message says why", async () => {
    const toasts = leaving();
    const answer = await toasts.settle(never, async () => {
      toasts.show({ message: "The stock changed.", tone: "error", rejected: "stock_changed" });
    });
    expect(answer).toEqual({ lines: [], rejected: true });
    toasts.stay({ message: "Still signed in." });
    expect(toasts.current()?.message).toBe("Still signed in. The stock changed.");
    // The next time it starts afresh.
    expect(await toasts.settle(never, noRest)).toEqual({ lines: [], rejected: false });
  });

  test("turns a change down while the server ends the session, and takes it back", async () => {
    const toasts = createToasts();
    toasts.setSigningOut("ending");
    const [shown, sent] = [change("A"), change("B")];
    toasts.show({ message: "A", change: shown });
    await toasts.send(sent);
    for (const { save } of [shown, sent]) expect(save).not.toHaveBeenCalled();
    for (const { undo } of [shown, sent]) expect(undo).toHaveBeenCalledOnce();
    expect(linesOf(toasts)).toEqual([
      ["A", { kind: "too_late" }],
      ["B", { kind: "too_late" }],
    ]);
    expect(toasts.current()?.undo).toBeUndefined();

    // The reason for staying comes first, and what was said before stays.
    toasts.stay({ message: "Still signed in." });
    expect(toasts.current()?.message).toBe("Still signed in.");
    expect(linesOf(toasts)).toHaveLength(2);
  });

  test.each([
    ["stays", true],
    ["not_undone", false],
  ])("undoes nothing while the server ends the session, and says so: %s", (kind, arrived) => {
    const toasts = createToasts(() => arrived);
    toasts.setSigningOut("saving");
    const undo = vi.fn();
    toasts.show({ message: "Milk eaten", undo });
    toasts.setSigningOut("ending");
    toasts.undo(toasts.current()?.id ?? 0);
    expect(undo).not.toHaveBeenCalled();
    expect(linesOf(toasts)).toEqual([["Milk eaten", { kind }]]);
    expect(toasts.current()?.undo).toBeUndefined();
  });
});
