// Fails when a border radius of the app is not a step of the scale in `src/index.css`. Canvas and
// SVG shapes are pictures and stay out of it, and so does the public website (radii.ts).
import { radii, read, STEPS, sources } from "./radii.ts";

let count = 0;
let failed = false;
for (const file of sources()) {
  const code = read(file);
  for (const { at, text, onScale } of radii(file, code)) {
    count += 1;
    if (onScale) continue;
    failed = true;
    console.error(`${file}:${code.slice(0, at).split("\n").length}: ${text}`);
  }
}
if (failed) {
  console.error(`
These corners are not on the scale. Write rounded-{${STEPS.join(",")}} as a whole class, or
var(--radius-…) in CSS. A radius put together while the app runs cannot be checked. Only the first
\`@theme static\` block of src/index.css sets a step, once.
Every string counts as classes: a text with the word "rounded" belongs in src/i18n/{de,en}.json.
docs/design-system.md says what each step is for.`);
  process.exit(1);
}
console.log(`${count} radii, all on the scale of ${STEPS.length} steps`);
