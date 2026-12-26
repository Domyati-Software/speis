import { expect, type Locator, type Page, test } from "@playwright/test";

/** Opens the homepage once React runs it: a click on the server-rendered page before then opens
 * no step. The theme button turns on at that point. The first page of a run waits for the dev
 * server to build the app, which takes longer than a check on a page that already runs. */
async function openHomepage(page: Page, path: string) {
  await page.goto(path);
  const theme = /^(Switch to (dark|light) mode|(Dunklen|Hellen) Modus aktivieren)$/;
  await expect(page.getByRole("button", { name: theme })).toBeEnabled({ timeout: 30_000 });
}

/** Picks a step of the story. Only the picked step shows its demo. */
async function openStep(
  page: Page,
  id: "ereceipts" | "problem" | "shopping" | "assistant" | "recipes" | "check",
) {
  const step = page.locator(`#${id} h3 button`);
  await step.click();
  await expect(step).toHaveAttribute("aria-expanded", "true");
}

test("homepage menu jumps to the example shopping list on a phone", async ({ page }) => {
  await page.goto("/");
  const menu = page.getByRole("button", { name: "Hauptmenü" });
  await menu.click();
  const links = page.getByRole("navigation", { name: "Hauptmenü" });
  await expect(links).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(links).toBeHidden();
  await menu.click();
  await links.getByRole("link", { name: "Einkaufsliste" }).click();
  await expect(links).toBeHidden();
  await expect(page.getByRole("heading", { name: "Ihr seid im Supermarkt." })).toBeInViewport();

  const bread = page.getByRole("checkbox", { name: "Sauerteigbrot" });
  const packedGroceries = page.getByRole("progressbar", { name: "Einkaufsliste" });
  await expect(packedGroceries).toHaveAttribute("value", "1");
  await bread.check();
  await expect(packedGroceries).toHaveAttribute("value", "2");
  await expect(
    page.getByRole("listitem").filter({ has: bread }).getByText("Von dir eingepackt"),
  ).toBeVisible();
  await bread.press("Space");
  await expect(bread).not.toBeChecked();
  await expect(packedGroceries).toHaveAttribute("value", "1");
});

test("desktop homepage supports keyboard navigation in English", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/en");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const start = page.getByRole("link", { name: "Get started free" });
  await expect(start).toBeFocused();
  await expect(start).toHaveAttribute("href", "/login");

  const nav = page.getByRole("navigation", { name: "Main menu" });
  await expect(nav.getByRole("link")).toHaveText([
    "Receipts",
    "Inventory",
    "Shopping list",
    "AI Assistant",
    "Recipes",
  ]);
  await nav.getByRole("link", { name: "Receipts" }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "You unpack. Speis reads the receipt." }),
  ).toBeInViewport();
});

test("the pantry fills on scroll, rewinds, and skips the sequence with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openHomepage(page, "/en");
  const hero = page.locator(".pantry-hero");
  const intro = hero.getByRole("heading", { level: 1 });
  await expect(intro).toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, innerHeight * 1.3));
  await expect(hero.getByText(/Snap your receipt/)).toBeInViewport();
  await expect(hero.locator(".door-inside")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, innerHeight * 2));
  await expect(hero.getByText(/Know at a glance/)).toBeInViewport();
  await expect(hero.locator(".milk-reminder")).toHaveCSS("opacity", "1");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(intro).toBeInViewport();
  await expect(hero.locator(".door-inside")).toBeHidden();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => window.scrollTo(0, innerHeight));
  await expect(page.getByRole("heading", { name: "Speis Intelligence" })).toBeInViewport();
});

test("Speis Intelligence remembers each receipt match and uses the corrected date", async ({
  page,
}) => {
  await openHomepage(page, "/en");
  const scan = page.getByRole("complementary", { name: "Sample receipt scan" });
  await scan.scrollIntoViewIfNeeded();
  await expect(scan.getByRole("heading", { name: "Speis Intelligence" })).toBeInViewport();
  const milk = scan.getByRole("button", { name: /WHL MILK 3.8%.*Whole milk/ });
  const eggs = scan.getByRole("button", { name: /F\/R EGGS 10PK.*Free-range eggs/ });
  await expect(milk).toBeInViewport();
  await expect(eggs).toBeInViewport();
  await milk.press("Enter");
  await expect(scan).toContainText("Est. 8 days");
  await page.keyboard.press("Tab");
  await expect(scan.getByRole("button", { name: "In 4 days" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(scan).toContainText("Your next receipt");
  await expect(scan).toContainText("WHL MILK 3.8%");
  await expect(scan).toContainText("Whole milk");
  await expect(scan.locator("s")).toHaveText("8 days");
  await expect(scan).toContainText("~4 days");
  await expect(scan).toContainText("Learned for your fridge");
  await scan.getByRole("link", { name: "See the next receipt" }).click();
  const receipt = page.locator("#ocr");
  const fridge = page.getByRole("list", { name: "Fridge" });
  await expect(receipt.getByRole("listitem").filter({ hasText: "Whole milk" })).toContainText(
    "~4 days",
  );
  await openStep(page, "problem");
  await expect(fridge.getByRole("listitem").filter({ hasText: "Whole milk" })).toContainText(
    "1 day",
  );
  await openStep(page, "assistant");
  await page.getByRole("button", { name: "Do we still have milk?" }).click();
  await expect(page.getByText(/about 1 day left/)).toBeVisible();
  await scan.getByRole("button", { name: "Replay scan" }).click();
  await eggs.click();
  await expect(scan).toContainText("Est. 21 days");
  await scan.getByRole("button", { name: "In 18 days" }).click();
  await expect(scan).toContainText("F/R EGGS 10PK");
  await expect(scan).toContainText("Free-range eggs");
  await expect(scan.locator("s")).toHaveText("21 days");
  await expect(scan).toContainText("~18 days");
  await expect(scan).not.toContainText("Whole milk");
  await scan.getByRole("link", { name: "See the next receipt" }).click();
  const learned = receipt.getByRole("listitem").filter({ hasText: "Free-range eggs" });
  await expect(learned).toBeInViewport();
  await expect(learned).toContainText("~18 days");
  await openStep(page, "problem");
  await expect(fridge.getByRole("listitem").filter({ hasText: "Free-range eggs" })).toContainText(
    "15 days",
  );
});

test("follow Saturday’s groceries from the receipt to Tuesday’s dinner", async ({ page }) => {
  await openHomepage(page, "/en");
  await page.getByRole("link", { name: "How it works" }).click();
  const journey = page.getByRole("region", { name: /From one receipt/ });
  await expect(journey.getByRole("heading", { level: 2 })).toBeInViewport();
  const stops = ["ereceipts", "problem", "shopping", "assistant", "recipes", "check"];
  const steps = journey.locator(":scope > ol > li");
  await expect(steps).toHaveCount(stops.length);
  for (const [index, id] of stops.entries()) {
    await expect(steps.nth(index)).toHaveId(id);
  }

  await expect(steps.first()).toContainText("Fridge · ~3 days");
  await expect(steps.first().getByText("From your dates")).toBeVisible();
  await journey.getByRole("link", { name: "See what’s left three days later" }).click();
  const fridge = journey.getByRole("list", { name: "Fridge" });
  await expect(fridge.getByText("Tomatoes")).toBeInViewport();
  await expect(fridge.getByRole("listitem").filter({ hasText: "Tomatoes" })).toContainText("Today");
  await expect(journey.getByText("You buy milk every 3 days")).toBeVisible();
  await journey.getByRole("button", { name: "Mark as empty" }).click();
  await fridge.getByRole("link", { name: /Whole milk/ }).click();
  await expect(journey.getByRole("checkbox", { name: "Whole milk" })).toBeInViewport();
  await expect(journey.getByText("Auto-added · 0 of 1 left")).toBeVisible();
  await journey.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(journey.getByText("~€1.79 saved")).toBeVisible();
  await journey.getByRole("link", { name: "Plan tonight’s dinner" }).click();
  await expect(journey.getByRole("heading", { name: "What’s for dinner?" })).toBeInViewport();
  await expect(journey.getByText(/Gemini, ChatGPT and Claude can check/)).toBeInViewport();
  await journey.getByRole("link", { name: "View recipe" }).click();
  await expect(journey.getByRole("heading", { name: "Tomato & spinach pasta" })).toBeInViewport();
  await journey.getByRole("button", { name: "Put Parmesan on the shopping list" }).click();
  await expect(journey.getByRole("heading", { name: "Pasta it is." })).toBeVisible();
  await journey.getByRole("link", { name: /View shopping list/ }).click();
  for (const name of ["Whole milk", "Parmesan"]) {
    await expect(journey.getByRole("checkbox", { name })).toBeInViewport();
  }
});

for (const { path, title, milk, stock, skip, savings, undo } of [
  {
    path: "/#shopping",
    title: "Ihr seid im Supermarkt.",
    milk: "Hafermilch",
    stock: "Noch 1 zu Hause",
    skip: "Weglassen",
    savings: "~1,79 € gespart",
    undo: "Rückgängig",
  },
  {
    path: "/en/#shopping",
    title: "You stop at the store.",
    milk: "Oat milk",
    stock: "1 still at home",
    skip: "Skip",
    savings: "~€1.79 saved",
    undo: "Undo",
  },
]) {
  test(`skipping a spare carton shows reversible savings at ${path}`, async ({ page }) => {
    await openHomepage(page, path);
    const shopping = page.locator("#shopping");
    await expect(shopping.getByRole("heading", { name: title })).toBeInViewport();
    await expect(shopping.getByText(milk)).toBeVisible();
    await expect(shopping.getByText(stock)).toBeVisible();
    await expect(shopping.getByText(savings)).toHaveCount(0);
    await shopping.getByRole("button", { name: skip }).click();
    await expect(shopping.getByText(savings)).toBeVisible();
    await shopping.getByRole("button", { name: undo }).click();
    await expect(shopping.getByText(milk)).toBeVisible();
    await expect(shopping.getByText(savings)).toHaveCount(0);
  });
}

test("the comparison counts one photo for a weekly shop and leads on to the examples", async ({
  page,
}) => {
  await openHomepage(page, "/en");
  const effort = page.getByRole("region", { name: "23 items. One photo." });
  await expect(effort.getByRole("heading", { name: "Barcode by barcode" })).toBeVisible();
  await expect(effort.getByText("23 scans")).toBeVisible();
  await expect(effort.getByText("1 photo", { exact: true })).toBeVisible();
  await effort.getByRole("link", { name: /let e-receipts arrive by email/ }).click();
  await expect(page.locator("#ereceipts").getByText("One email")).toBeInViewport();
});

for (const width of [390, 1280]) {
  test(`each step teaches one thing beside its own demo at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openHomepage(page, "/en");
    const journey = page.locator("#journey");
    const demos = journey.locator(".story-stage");
    /** Where the steps and what follows the story stand on the page. */
    const places = () =>
      journey.evaluate((story) =>
        [...story.querySelectorAll("h3 button, :scope > ul")].map((part) =>
          Math.round(part.getBoundingClientRect().top + window.scrollY),
        ),
      );
    const before = await places();
    const steps = [
      ["ereceipts", "Correct it once, for everyone", "Receipt read · 4 items"],
      ["problem", "Dates from your own kitchen", "Our kitchen"],
      ["shopping", "The last one lists itself", "Shared list · live"],
      ["assistant", "Ask the AI you already use", "Example chat with Speis"],
      ["recipes", "Cooking updates your kitchen", "Tomato & spinach pasta"],
      ["check", "Speis asks before it is wrong", "Fridge check"],
    ] as const;
    // A closed step names its lesson in its row.
    for (const [id, lesson] of steps.slice(1)) {
      const row = page.locator(`#${id}`).getByRole("paragraph").filter({ hasText: lesson });
      await expect(row).toBeVisible();
    }
    for (const [id, lesson, demo] of steps) {
      await openStep(page, id);
      await expect(demos.filter({ visible: true })).toHaveCount(1);
      const step = page.locator(`#${id}`);
      await expect(step.locator("strong").getByText(lesson, { exact: true })).toBeInViewport();
      await expect(step.getByText(demo).first()).toBeVisible();
      await expect(step.locator("h3 button")).toBeInViewport();
      if (width >= 900)
        expect(await places(), `nothing moves when ${id} is picked`).toEqual(before);
    }
    const more = journey.locator(":scope > ul > li");
    await expect(more).toHaveCount(3);
    await expect(more.last()).toContainText("When Speis isn’t the right pick");
  });
}

test("the fridge check asks about three foods and counts the answers", async ({ page }) => {
  await openHomepage(page, "/en#check");
  const step = page.locator("#check");
  await expect(step.getByRole("heading", { name: "Is that still right?" })).toBeInViewport();
  const check = step.locator(".check-card");
  const progress = check.getByRole("progressbar", { name: "Progress" });
  for (const [food, why, answer] of [
    ["Free-range eggs", "Usually gone in ~7 days · last seen 8 days ago", "Still here"],
    ["Parmesan", "Opened 5 days ago", "Gone"],
    ["Yogurt", "Last seen 9 days ago · usually ~7 days", "Still here"],
  ] as const) {
    const lot = check.getByRole("group", { name: food });
    await expect(lot).toContainText(why);
    await lot.getByRole("button", { name: answer }).click();
  }
  await expect(progress).toHaveAttribute("value", "3");
  await expect(check).toContainText("Fridge is up to date");
  await expect(check.getByRole("listitem")).toHaveText(["2 Still here", "0 Less", "1 Gone"]);
  await check.getByRole("button", { name: "Check again" }).press("Enter");
  await expect(progress).toHaveAttribute("value", "0");
  // The answered buttons are gone. Tab goes on to the next food's.
  const eggs = check.getByRole("group", { name: "Free-range eggs" });
  await page.keyboard.press("Tab");
  await expect(eggs.getByRole("button", { name: "Still here" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(
    check.getByRole("group", { name: "Parmesan" }).getByRole("button", { name: "Still here" }),
  ).toBeFocused();
  await expect(
    step.getByRole("list", { name: "Speis also asks" }).getByRole("listitem"),
  ).toHaveText([
    /After a shop.*Still have the open milk from Saturday\?/,
    /In your reminder.*Also: is the milk still there\?/,
    /From the freezer.*frozen for 4 months/,
  ]);
});

for (const start of ["/en#problem", "/en"]) {
  test(`the back button returns to the step a link was opened from, starting at ${start}`, async ({
    page,
  }) => {
    await openHomepage(page, start);
    const kitchen = page.locator("#problem");
    if (start.includes("#")) await expect(kitchen.locator("h3 button")).toBeFocused();
    else await openStep(page, "problem");
    await kitchen.getByRole("button", { name: "Mark as empty" }).click();
    await kitchen.getByRole("link", { name: /Whole milk/ }).click();
    await expect(page.getByRole("list", { name: "Fridge" })).toBeHidden();
    await page.goBack();
    await expect(page.getByRole("list", { name: "Fridge" })).toBeVisible();
    await expect(kitchen.getByRole("button", { name: "Undo" })).toBeVisible();
  });
}

/** The bottom edge of the floating header and the top edge of a part of the page. */
async function underHeader(page: Page, part: Locator) {
  const header = await page.getByRole("banner").boundingBox();
  const box = await part.boundingBox();
  return { header: (header?.y ?? 0) + (header?.height ?? 0), top: box?.y ?? -1 };
}

for (const width of [390, 1280]) {
  test(`a link to receipts by email shows the receipt step from its heading at ${width} pixels`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openHomepage(page, "/en");
    await page.getByRole("link", { name: /let e-receipts arrive by email/ }).click();
    const step = page.locator("#ereceipts");
    await expect(step.getByText("One email")).toBeInViewport();
    const heading = step.getByRole("heading", { name: /Speis reads the receipt/ });
    await expect(heading).toBeInViewport();
    const { header, top } = await underHeader(page, heading);
    expect(top, "the heading starts below the header").toBeGreaterThanOrEqual(header);
  });
}

for (const how of ["a click", "the Enter key"]) {
  test(`on a short wide screen a step picked far down the list by ${how} still shows its demo`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openHomepage(page, "/en");
    const step = page.locator("#check");
    const heading = step.locator("h3 button");
    await heading.evaluate((button) => button.scrollIntoView({ block: "center" }));
    if (how === "a click") await heading.click();
    else await heading.press("Enter");
    await expect(heading).toHaveAttribute("aria-expanded", "true");
    const lesson = step.locator(".story-lesson");
    await expect(lesson).toBeInViewport({ ratio: 1 });
    const { header, top } = await underHeader(page, lesson);
    expect(top, "the lesson starts below the header").toBeGreaterThanOrEqual(header);
    await expect(step.getByRole("button", { name: "Still here" })).toBeInViewport({ ratio: 1 });
  });
}

for (const { width, height } of [
  { width: 1024, height: 768 },
  { width: 900, height: 700 },
]) {
  test(`in a ${width} by ${height} window the keyboard never leaves what it focuses off the screen`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openHomepage(page, "/en");
    const focused = page.locator(":focus");
    for (const id of ["ereceipts", "problem", "shopping", "assistant", "recipes", "check"]) {
      const step = page.locator(`#${id}`);
      const heading = step.locator("h3 button");
      await heading.evaluate((button) => button.scrollIntoView({ block: "center" }));
      await heading.press("Enter");
      await expect(heading).toHaveAttribute("aria-expanded", "true");
      await expect(focused, `after picking ${id}`).toBeInViewport({ ratio: 1 });
      const controls = await step.locator(".story-stage").locator("a[href], button, input").count();
      expect(controls, `${id} has controls to reach`).toBeGreaterThan(0);
      let reached = 0;
      for (let tabs = 0; reached < controls && tabs < controls + 10; tabs++) {
        await page.keyboard.press("Tab");
        if ((await step.locator(".story-stage :focus").count()) === 0) continue;
        reached++;
        await expect(focused, `control ${reached} of ${id}`).toBeInViewport({ ratio: 0.9 });
      }
      expect(reached, `every control of ${id} takes the focus`).toBe(controls);
    }
  });
}

test("on a short wide screen the fridge check shows each food to the keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await openHomepage(page, "/en");
  const step = page.locator("#check");
  const heading = step.locator("h3 button");
  await heading.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await heading.press("Enter");
  const clearOfHeader = async (part: Locator) => {
    await expect(part).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const { header, top } = await underHeader(page, part);
        return top - header;
      }, "it starts below the header")
      .toBeGreaterThanOrEqual(0);
  };
  for (const food of ["Free-range eggs", "Parmesan", "Yogurt"]) {
    await page.keyboard.press("Tab");
    await expect(step.getByRole("button", { name: "Still here" })).toBeFocused();
    await clearOfHeader(step.getByRole("group", { name: food }));
    await page.keyboard.press("Enter");
  }
  await clearOfHeader(step.getByText("Fridge is up to date"));
});

test("on a short wide screen Back to a step far down the list keeps the focus on the screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openHomepage(page, "/en");
  const heading = page.locator("#check h3 button");
  await heading.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await heading.press("Enter");
  await page
    .getByRole("navigation", { name: "Main menu" })
    .getByRole("link", { name: "Recipes" })
    .press("Enter");
  await expect(page.locator("#recipes h3 button")).toBeFocused();
  await page.goBack();
  await expect(heading).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(":focus")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#check .story-lesson")).toBeInViewport({ ratio: 1 });
});

test("the menu reaches a step by keyboard with its row and its demo on the screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openHomepage(page, "/en");
  await page
    .getByRole("navigation", { name: "Main menu" })
    .getByRole("link", { name: "Recipes" })
    .press("Enter");
  const step = page.locator("#recipes");
  await expect(step.locator("h3 button")).toBeFocused();
  await expect(step.locator("h3 button")).toBeInViewport({ ratio: 1 });
  await expect(step.locator(".story-lesson")).toBeInViewport({ ratio: 1 });
});

test("using up the last carton updates the fridge, shared list and assistant", async ({ page }) => {
  await openHomepage(page, "/en");
  const kitchen = page.locator("#problem");
  const fridge = page.getByRole("list", { name: "Fridge" });
  const milk = page.getByRole("checkbox", { name: "Whole milk" });
  await openStep(page, "shopping");
  await expect(page.getByRole("checkbox", { name: "Sourdough bread" })).toBeVisible();
  await expect(milk).toHaveCount(0);
  await openStep(page, "problem");
  await kitchen.getByRole("button", { name: "Mark as empty" }).click();
  await expect(kitchen.getByRole("status")).toHaveText("Added automatically");
  await fridge.getByRole("link", { name: /Whole milk/ }).click();
  await expect(milk).toBeInViewport();
  await openStep(page, "assistant");
  await page.getByRole("button", { name: "Do we still have milk?" }).click();
  await expect(page.getByText(/You used the last carton/)).toBeVisible();
  await openStep(page, "shopping");
  await milk.check();
  await openStep(page, "problem");
  await expect(kitchen.getByRole("status")).toHaveText("Picked up by you");
  await kitchen.getByRole("button", { name: "Undo" }).click();
  await expect(fridge.getByRole("listitem").filter({ hasText: "Whole milk" })).toContainText(
    "1 day",
  );
  await openStep(page, "shopping");
  await expect(page.getByRole("checkbox", { name: "Sourdough bread" })).toBeVisible();
  await expect(milk).toHaveCount(0);
  await openStep(page, "assistant");
  await expect(page.getByText(/Yes, there’s whole milk/)).toBeVisible();
});

test("browse the example kitchen and shop for a missing ingredient", async ({ page }) => {
  await openHomepage(page, "/en");
  await openStep(page, "problem");
  const freezer = page.getByRole("button", { name: "Freezer" });
  await freezer.press("Enter");
  await expect(freezer).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("list", { name: "Freezer" })).toContainText("Berries");
  await page.getByRole("button", { name: "Pantry" }).click();
  await expect(page.getByRole("list", { name: "Pantry" })).toContainText("Penne");

  const cheese = page.getByRole("checkbox", { name: "Parmesan" });
  await openStep(page, "shopping");
  await expect(cheese).toHaveCount(0);
  await openStep(page, "recipes");
  await page.getByRole("button", { name: "Put Parmesan on the shopping list" }).press("Enter");
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  await page.getByRole("link", { name: "View shopping list" }).click();
  await expect(cheese).toBeInViewport();
  await cheese.check();
  await expect(page.getByText("2 of 4 packed")).toBeVisible();
  await openStep(page, "recipes");
  await undo.click();
  await openStep(page, "shopping");
  await expect(cheese).toHaveCount(0);
  await expect(page.getByText("1 of 3 packed")).toBeVisible();
});

test("undoing the assistant’s addition clears its reply even after adding from the recipe", async ({
  page,
}) => {
  await openHomepage(page, "/en");
  const chat = page.locator("#assistant");
  const recipe = page.locator("#recipes");
  const cheese = page.getByRole("checkbox", { name: "Parmesan" });
  await openStep(page, "assistant");
  await chat.getByRole("button", { name: /Can you add Parmesan/ }).click();
  await expect(chat.getByText("Parmesan added to your shared list.")).toBeVisible();
  await openStep(page, "shopping");
  await cheese.check();
  await openStep(page, "recipes");
  await recipe.getByRole("button", { name: "Undo" }).click();
  await openStep(page, "shopping");
  await expect(cheese).toHaveCount(0);
  await openStep(page, "assistant");
  const dinner = chat.getByRole("button", { name: /Dinner/ });
  await expect(dinner).toHaveAttribute("aria-pressed", "true");
  await openStep(page, "recipes");
  await recipe.getByRole("button", { name: "Put Parmesan on the shopping list" }).click();
  await openStep(page, "shopping");
  await expect(cheese).not.toBeChecked();
  await openStep(page, "assistant");
  await expect(dinner).toHaveAttribute("aria-pressed", "true");
  await expect(chat.getByText(/On list/)).toBeVisible();
});

test("try a sample assistant question and explore the FAQ in German", async ({ page }) => {
  await openHomepage(page, "/");
  await openStep(page, "assistant");
  await page.getByRole("button", { name: "Haben wir noch Milch?" }).click();
  await expect(page.getByText(/Ja, im Kühlschrank steht Vollmilch/)).toBeVisible();
  const addCheese = page.getByRole("button", { name: "Setzt du Parmesan auf die Liste?" });
  await addCheese.click();
  await page.locator("#assistant").getByRole("link", { name: "Zur Einkaufsliste" }).click();
  const cheese = page.getByRole("checkbox", { name: "Parmesan" });
  await expect(cheese).toBeInViewport();
  await cheese.check();
  await openStep(page, "assistant");
  await addCheese.click();
  await expect(page.getByText(/Du hast den Parmesan/)).toBeVisible();
  await openStep(page, "shopping");
  await expect(cheese).toBeChecked();
  await openStep(page, "recipes");
  await expect(page.getByRole("heading", { name: "Heute gibt’s Pasta." })).toBeVisible();
  await page.getByRole("button", { name: "Eine Portion für morgen aufheben" }).click();
  await expect(page.getByText("1 Portion · Morgen")).toBeVisible();
  await expect(page.locator("#recipes").getByRole("status")).toContainText("Verbraucht");
  await page.getByRole("button", { name: "Zurück zum Rezept" }).click();
  await openStep(page, "shopping");
  await expect(cheese).toBeChecked();
  await page.getByRole("contentinfo").getByRole("link", { name: "Häufige Fragen" }).click();
  const question = page.getByText("Was mache ich ohne Kassenbon?");
  await expect(question).toBeInViewport();
  await question.press("Enter");
  await expect(page.getByText(/Scanne den Barcode/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Haushalt starten" })).toHaveAttribute(
    "href",
    "/login",
  );
});

test("the English homepage carries dark mode and language through sign-up", async ({ page }) => {
  await page.goto("/en");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.getByRole("link", { name: "Get started free" }).click();
  const signIn = page.getByRole("link", { name: "Sign in with Google" });
  await expect(signIn).toHaveAttribute("href", /[?&]locale=en\b/);
  await expect(page.locator("html")).toHaveAttribute("data-app-theme", "dark");
  await page.getByLabel("Your name").fill(`E2E ${crypto.randomUUID().slice(0, 8)}`);
  await page.getByRole("button", { name: "Dev sign-in" }).click();
  await expect(page).toHaveURL(/\/welcome\?step=intro/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("html")).toHaveAttribute("data-app-theme", "dark");
});

/** The stores the homepage says Speis reads receipts from. */
const ADVERTISED = [
  "Aldi",
  "Kaufland",
  "EDEKA",
  "Wolt Market",
  "REWE",
  "Nahkauf",
  "BILLA",
  "dm",
  "Rossmann",
  "Lidl",
  "Netto",
  "SPAR",
  "HOFER",
  "Flink",
] as const;

for (const { path, label } of [
  { path: "/", label: "Liest Kassenbons von" },
  { path: "/en", label: "Reads receipts from" },
]) {
  test(`the homepage at ${path} shows the logo of every store Speis reads`, async ({ page }) => {
    await openHomepage(page, path);
    const read = page.getByRole("list", { name: label });
    await expect(read.getByRole("img")).toHaveCount(ADVERTISED.length);
    for (const store of ADVERTISED) {
      const logo = read.getByRole("img", { name: store, exact: true });
      await expect(logo).toBeVisible();
      await expect
        .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
    }
  });
}
