import { describe, expect, test, vi } from "vitest";
import type { Outcome } from "../data/outcome";
import { TooLate } from "./changes";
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
  return { what, save, undo: vi.fn(), end: (outcome: Outcome) => end(outcome) };
}
const settled = () => new Promise((resolve) => setTimeout(resolve));
const noRest = async () => {};
const never = new AbortController().signal;

/** What the toast says of each change. */
const linesOf = (toasts: ReturnType<typeof createToasts>) =>
  toasts.current()?.lines?.map(({ change, state }) => [change.what, state]);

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
    const { lines, open } = await waited;
    expect(lines.map(({ change, state }) => [change.what, state])).toEqual([
      ["A", refused],
      ["C", unknown],
    ]);
    expect(open).toBe(false);
    expect(toasts.current()).toBeNull();
  });

  test("names what is still on its way when it gives up, and each line follows its change", async () => {
    const toasts = leaving();
    const [a, b, c] = [change("A"), change("B"), change("C")];
    for (const sent of [a, b, c]) void toasts.send(sent);
    const patience = new AbortController();
    const waited = toasts.settle(patience.signal, noRest);
    patience.abort();
    const { lines, open } = await waited;
    expect(open).toBe(true);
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

  test("waits for other requests, and knows when one failed", async () => {
    const toasts = leaving();
    let fail = () => {};
    const request = toasts.run(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error("no"));
        }),
    );
    const waited = toasts.settle(never, noRest);
    fail();
    await expect(request).rejects.toThrow("no");
    expect(await waited).toEqual({ lines: [], failed: true, open: false });
  });

  test("turns a change down while the server ends the session, and takes it back", async () => {
    const toasts = createToasts();
    toasts.setSigningOut("ending");
    const [shown, sent] = [change("A"), change("B")];
    toasts.show({ message: "A", change: shown });
    await toasts.send(sent);
    const request = vi.fn(async () => {});
    await expect(toasts.run(request)).rejects.toThrow(TooLate);
    for (const begun of [shown.save, sent.save, request]) expect(begun).not.toHaveBeenCalled();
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
});
