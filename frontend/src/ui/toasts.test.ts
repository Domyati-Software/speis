import { describe, expect, test, vi } from "vitest";
import type { Outcome } from "../data/outcome";
import { createToasts } from "./toasts";

const refused: Outcome = { kind: "refused", detail: null };
const unknown: Outcome = { kind: "unknown" };

/** A change whose end the test decides. */
function change(what: string) {
  let end = (_: Outcome) => {};
  const save = vi.fn(
    () =>
      new Promise<Outcome>((resolve) => {
        end = resolve;
      }),
  );
  return { what, save, end: (outcome: Outcome) => end(outcome) };
}
const settled = () => new Promise((resolve) => setTimeout(resolve));

describe("createToasts", () => {
  test("a change is sent once its toast is replaced or goes, and not when it is undone", () => {
    const toasts = createToasts();
    const [replaced, gone, undone] = [change("A"), change("B"), change("C")];
    const undo = vi.fn();
    toasts.show({ message: "A", change: replaced });
    toasts.show({ message: "B", change: gone });
    expect(replaced.save).toHaveBeenCalledOnce();
    expect(gone.save).not.toHaveBeenCalled();
    toasts.dismiss();
    expect(gone.save).toHaveBeenCalledOnce();

    toasts.show({ message: "C", change: undone, undo });
    toasts.undo(toasts.current()?.id ?? 0);
    toasts.dismiss();
    expect(undo).toHaveBeenCalledOnce();
    expect(undone.save).not.toHaveBeenCalled();
  });

  test("undo of a toast that is gone does nothing", () => {
    const toasts = createToasts();
    const undo = vi.fn();
    toasts.show({ message: "A", change: change("A"), undo });
    const id = toasts.current()?.id ?? 0;
    toasts.dismiss();
    toasts.undo(id);
    expect(undo).not.toHaveBeenCalled();
  });

  test("two changes that fail are told in one toast, and a saved one says nothing", async () => {
    const toasts = createToasts();
    const [a, b, c] = [change("A"), change("B"), change("C")];
    for (const sent of [a, b, c]) void toasts.send(sent);
    a.end(refused);
    b.end({ kind: "saved" });
    await settled();
    c.end(unknown);
    await settled();
    expect(toasts.current()?.message).toEqual([
      { what: "A", outcome: refused },
      { what: "C", outcome: unknown },
    ]);
  });

  test("whoever ends the toast tells how its change ended", async () => {
    const toasts = createToasts();
    const a = change("A");
    toasts.show({ message: "A", change: a });
    const ended = toasts.end(new AbortController().signal);
    a.end(refused);
    expect(await ended).toEqual([{ what: "A", outcome: refused }]);
    await settled();
    expect(toasts.current()).toBeNull();
  });

  test("of a change that was given up on, only a no is news later", async () => {
    const toasts = createToasts();
    const changes = [change("A"), change("B"), change("C")];
    for (const sent of changes) void toasts.send(sent);
    const waiting = new AbortController();
    const ended = toasts.end(waiting.signal);
    waiting.abort();
    expect((await ended).map(({ outcome }) => outcome)).toEqual([unknown, unknown, unknown]);

    const [a, b, c] = changes;
    a?.end({ kind: "saved" });
    b?.end(unknown);
    await settled();
    expect(toasts.current()).toBeNull();
    c?.end(refused);
    await settled();
    expect(toasts.current()?.message).toEqual([{ what: "C", outcome: refused }]);
  });
});
