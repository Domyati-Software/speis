// Fails when a border radius is not a step of the scale in `src/index.css`: a one-off class such
// as `rounded-[18px]`, a Tailwind step the scale leaves out such as `rounded-md`, a size written in
// CSS or an inline style, a step that gets another size somewhere else, and a radius that is put
// together while the app runs. Canvas and SVG shapes are pictures and stay out of it, and so does
// the public website (`WEBSITE` in radii.ts).
import { problem, radii, read, STEPS, sources } from "./radii.ts";

const found = sources().flatMap((file) => radii(file, read(file)));
let failed = false;

for (const radius of found) {
  const wrong = problem(radius);
  if (!wrong) continue;
  failed = true;
  const { file, line, target, text } = radius;
  console.error(
    `${file}:${line}: ${text.includes(target) ? text : `${target}: ${text}`} ${wrong}.`,
  );
}
if (failed) {
  console.error(
    `\nThe steps are rounded-{${STEPS.join(",")}}, or var(--radius-…) in CSS.` +
      "\ndocs/design-system.md says what each step is for.",
  );
  process.exit(1);
}
console.log(`${found.length} radii, all on the scale of ${STEPS.length} steps`);
