import { afterEach, expect, it, vi } from "vitest";
import { visibleTime } from "./visibleTime";

afterEach(() => {
  vi.useRealTimers();
});
it("counts only visible time and marks a receipt once", () => {
  vi.useFakeTimers();
  const done = vi.fn();
  const run = visibleTime(done);
  run(true);
  vi.advanceTimersByTime(7000);
  run(false);
  vi.advanceTimersByTime(20000);
  run(true);
  vi.advanceTimersByTime(4999);
  expect(done).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  run(false);
  run(true);
  vi.advanceTimersByTime(15000);
  expect(done).toHaveBeenCalledTimes(1);
});
it("cancels the timer on departure", () => {
  vi.useFakeTimers();
  const done = vi.fn();
  const run = visibleTime(done);
  run(true);
  run(false);
  vi.advanceTimersByTime(13000);
  expect(done).not.toHaveBeenCalled();
});
