import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".tsx") ? [path] : [];
  });
}

test("every font size on a screen is a named step", () => {
  // A size in square brackets is a one-off. The steps live in system.css, where a missing one is
  // added for every screen at once. A fluid size (`clamp`) has no step and stays.
  const oneOffs = sources("src").flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/text-\[[0-9.]+(?:px|rem)\]/g)].map(
      (match) => `${path}: ${match[0]}`,
    ),
  );
  expect(oneOffs).toEqual([]);
});

test("an action says its tone with data-tone, not with a colour", () => {
  const coloured = sources("src").flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/className="([^"]*\baction-(?:text|outline)\b[^"]*)"/g)]
      .filter(([, classes = ""]) => /(?:^| )text-(?:danger-ink|ink-[23])(?: |$)/.test(classes))
      .map(([, classes]) => `${path}: ${classes}`),
  );
  expect(coloured).toEqual([]);
});
