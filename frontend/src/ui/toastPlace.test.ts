import { expect, test } from "vitest";
import { follow, type Way } from "./toastPlace";

type Step = Partial<Pick<Way, "goal" | "page">> & { acts?: true };

const goes = (goal: string): Step => ({ goal });
const arrives = (page: string): Step => ({ page });
/** A sheet that opens or closes, or a toast that takes the place of the one before. */
const byItself: Step = {};
const byThePerson: Step = { acts: true };

/** Cooked on the recipe, and Home is not there yet. */
const LATE = { goal: "home", page: "recipe" };
const ON_THE_RECIPE = { goal: "recipe", page: "recipe" };

test.each<[string, typeof LATE, [Step, "stays" | "down"][]]>([
  ["its page comes late", LATE, [[arrives("home"), "stays"]]],
  [
    "its page comes late, and then a refusal",
    LATE,
    [
      [arrives("home"), "stays"],
      [byItself, "stays"],
    ],
  ],
  [
    "a refusal, and then its late page",
    LATE,
    [
      [byItself, "stays"],
      [arrives("home"), "stays"],
    ],
  ],
  [
    "Back before its page is there, which closes the sheet first",
    LATE,
    [
      [byItself, "stays"],
      [goes("recipe"), "down"],
    ],
  ],
  [
    "Back before its page is there, which closes the sheet last",
    LATE,
    [
      [goes("recipe"), "down"],
      [byThePerson, "down"],
    ],
  ],
  [
    "Back before its page is there, and then Forward",
    LATE,
    [
      [goes("recipe"), "down"],
      [goes("home"), "down"],
      [arrives("home"), "down"],
    ],
  ],
  [
    "another tab before its page is there",
    LATE,
    [
      [goes("shopping"), "down"],
      [arrives("shopping"), "down"],
    ],
  ],
  [
    "Back or a button to another page",
    ON_THE_RECIPE,
    [
      [goes("recipes"), "down"],
      [arrives("recipes"), "down"],
    ],
  ],
  [
    "another page that is there at once",
    ON_THE_RECIPE,
    [[{ goal: "recipes", page: "recipes" }, "down"]],
  ],
  ["a sheet that Back, Escape or a button closes", ON_THE_RECIPE, [[byThePerson, "down"]]],
  ["a sheet that closes by itself", ON_THE_RECIPE, [[byItself, "stays"]]],
  [
    "a sheet that closes by itself on the page the person went to",
    ON_THE_RECIPE,
    [
      [goes("recipes"), "down"],
      [arrives("recipes"), "down"],
      [byItself, "stays"],
    ],
  ],
])("%s", (_, start, steps) => {
  let way: Way = { ...start, own: true };
  const moves = steps.map(([{ acts = false, ...change }]) => {
    const { down, ...next } = follow(way, { ...way, ...change }, acts);
    way = next;
    return down ? "down" : "stays";
  });
  expect(moves).toEqual(steps.map(([, move]) => move));
});
