// Keep the remaining budget across visibility changes and interaction pauses.
export function visibleTime(done: () => void) {
  let remaining = 12000;
  let start: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (running: boolean) => {
    if (running && start === undefined && remaining > 0) {
      start = performance.now();
      timer = setTimeout(() => {
        remaining = 0;
        start = undefined;
        done();
      }, remaining);
    } else if (!running && start !== undefined) {
      clearTimeout(timer);
      remaining = Math.max(1, remaining - (performance.now() - start));
      start = undefined;
    }
  };
}
