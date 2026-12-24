import { expect, type Locator, type Page, test } from "@playwright/test";

/** Opens the homepage once React runs it: a receipt method opened on the server-rendered page
 * before then can fall shut again. The theme button turns on at that point. */
async function openHomepage(page: Page, path: string) {
  await page.goto(path);
  const theme = /^(Switch to (dark|light) mode|(Dunklen|Hellen) Modus aktivieren)$/;
  await expect(page.getByRole("button", { name: theme })).toBeEnabled();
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
  await expect(page.getByRole("heading", { name: "Maya ist im Supermarkt." })).toBeInViewport();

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
    page.getByRole("heading", { name: "Maya unpacks. You scan the receipt." }),
  ).toBeInViewport();
  await page.getByText("Upload a PDF receipt").press("Enter");
  await expect(page.getByText(/Save the digital receipt/)).toBeVisible();
});

test("Speis Intelligence remembers each receipt match and uses the corrected date", async ({
  page,
}) => {
  await openHomepage(page, "/en");
  const scan = page.getByRole("complementary", { name: "Sample receipt scan" });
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
  await expect(scan).toContainText("Maya’s next receipt");
  await expect(scan).toContainText("WHL MILK 3.8%");
  await expect(scan).toContainText("Whole milk");
  await expect(scan.locator("s")).toHaveText("8 days");
  await expect(scan).toContainText("~4 days");
  await expect(scan).toContainText("Learned for your fridge");
  await scan.getByRole("link", { name: "See Maya’s receipt" }).click();
  const receipt = page.locator("#ocr");
  const fridge = page.getByRole("list", { name: "Fridge" });
  await expect(receipt.getByRole("listitem").filter({ hasText: "Whole milk" })).toContainText(
    "~4 days",
  );
  await expect(fridge.getByRole("listitem").filter({ hasText: "Whole milk" })).toContainText(
    "1 day",
  );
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
  await expect(receipt.getByRole("listitem").filter({ hasText: "Free-range eggs" })).toContainText(
    "~18 days",
  );
  await expect(fridge.getByRole("listitem").filter({ hasText: "Free-range eggs" })).toContainText(
    "15 days",
  );
  const sample = page.getByRole("complementary", { name: "Sample eBon" });
  await sample.getByRole("button", { name: "Try sample receipt" }).click();
  const stock = page.getByRole("complementary", { name: "Fridge" });
  await expect(stock.getByRole("status")).toHaveText("Sample · 4 items in stock");
  await expect(stock.getByRole("listitem").filter({ hasText: "Free-range eggs" })).toContainText(
    "15 days",
  );
});

test("follow Saturday’s groceries from the receipt to Tuesday’s dinner", async ({ page }) => {
  await openHomepage(page, "/en");
  await page.getByRole("link", { name: "How it works" }).click();
  const journey = page.getByRole("region", { name: /From one receipt/ });
  await expect(journey.getByRole("heading", { level: 2 })).toBeInViewport();
  const stops = ["ereceipts", "problem", "shopping", "assistant", "recipes"];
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
  const recipe = journey.getByRole("link", { name: "View recipe" });
  await expect(recipe).toBeInViewport();
  await recipe.click();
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
    title: "Maya ist im Supermarkt.",
    milk: "Hafermilch",
    stock: "Noch 1 zu Hause",
    skip: "Weglassen",
    savings: "~1,79 € gespart",
    undo: "Rückgängig",
  },
  {
    path: "/en/#shopping",
    title: "Maya stops at the store.",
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

test("a link to email forwarding opens the right receipt instructions", async ({ page }) => {
  await page.goto("/en#receipt-mail");
  await expect(page.getByText("Forward by email")).toBeInViewport();
  await expect(page.getByText(/Set up an email forwarding rule/)).toBeInViewport();
});

test("using up the last carton updates the fridge, shared list and assistant", async ({ page }) => {
  await openHomepage(page, "/en");
  const kitchen = page.locator("#problem");
  const fridge = page.getByRole("list", { name: "Fridge" });
  const milk = page.getByRole("checkbox", { name: "Whole milk" });
  await expect(milk).toHaveCount(0);
  await kitchen.getByRole("button", { name: "Mark as empty" }).click();
  await expect(kitchen.getByRole("status")).toHaveText("Added automatically");
  await fridge.getByRole("link", { name: /Whole milk/ }).click();
  await expect(milk).toBeInViewport();
  await page.getByRole("button", { name: "Do we still have milk?" }).click();
  await expect(page.getByText(/You used the last carton/)).toBeVisible();
  await milk.check();
  await expect(kitchen.getByRole("status")).toHaveText("Picked up by you");
  await kitchen.getByRole("button", { name: "Undo" }).click();
  await expect(milk).toHaveCount(0);
  await expect(fridge.getByRole("listitem").filter({ hasText: "Whole milk" })).toContainText(
    "1 day",
  );
  await expect(page.getByText(/Yes, there’s whole milk/)).toBeVisible();
});

test("browse the example kitchen and shop for a missing ingredient", async ({ page }) => {
  await openHomepage(page, "/en");
  const freezer = page.getByRole("button", { name: "Freezer" });
  await freezer.press("Enter");
  await expect(freezer).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("list", { name: "Freezer" })).toContainText("Berries");
  await page.getByRole("button", { name: "Pantry" }).click();
  await expect(page.getByRole("list", { name: "Pantry" })).toContainText("Penne");

  const cheese = page.getByRole("checkbox", { name: "Parmesan" });
  await expect(cheese).toHaveCount(0);
  await page.getByRole("button", { name: "Put Parmesan on the shopping list" }).press("Enter");
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeFocused();
  await page.getByRole("link", { name: "View shopping list" }).click();
  await expect(cheese).toBeInViewport();
  await cheese.check();
  await expect(page.getByText("2 of 4 packed")).toBeVisible();
  await undo.click();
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
  await chat.getByRole("button", { name: /Can you add Parmesan/ }).click();
  await expect(chat.getByText("Parmesan added to Maya’s list.")).toBeVisible();
  await cheese.check();
  await recipe.getByRole("button", { name: "Undo" }).click();
  await expect(cheese).toHaveCount(0);
  const dinner = chat.getByRole("button", { name: /Dinner/ });
  await expect(dinner).toHaveAttribute("aria-pressed", "true");
  await recipe.getByRole("button", { name: "Put Parmesan on the shopping list" }).click();
  await expect(cheese).not.toBeChecked();
  await expect(dinner).toHaveAttribute("aria-pressed", "true");
  await expect(chat.getByText(/On list/)).toBeVisible();
});

test("try a sample assistant question and explore the FAQ in German", async ({ page }) => {
  await openHomepage(page, "/");
  await page.getByRole("button", { name: "Haben wir noch Milch?" }).click();
  await expect(page.getByText(/Ja, im Kühlschrank steht Vollmilch/)).toBeVisible();
  const addCheese = page.getByRole("button", { name: "Setzt du Parmesan auf die Liste?" });
  await addCheese.click();
  await page.locator("#assistant").getByRole("link", { name: "Zur Einkaufsliste" }).click();
  const cheese = page.getByRole("checkbox", { name: "Parmesan" });
  await expect(cheese).toBeInViewport();
  await cheese.check();
  await addCheese.click();
  await expect(page.getByText(/Du hast den Parmesan/)).toBeVisible();
  await expect(cheese).toBeChecked();
  await expect(page.getByRole("heading", { name: "Heute gibt’s Pasta." })).toBeVisible();
  await page.getByRole("button", { name: "Eine Portion für morgen aufheben" }).click();
  await expect(page.getByText("1 Portion · Morgen")).toBeVisible();
  await expect(page.locator("#recipes").getByRole("status")).toContainText("Verbraucht");
  await page.getByRole("button", { name: "Zurück zum Rezept" }).click();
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

/** Which receipts of a store the homepage says Speis reads. */
const ADVERTISED = [
  { store: "Aldi", photo: true, pdf: false, email: false },
  { store: "Kaufland", photo: false, pdf: true, email: false },
  { store: "EDEKA", photo: true, pdf: true, email: true },
  { store: "Wolt Market", photo: false, pdf: true, email: true },
  { store: "REWE", photo: true, pdf: true, email: true },
  { store: "Nahkauf", photo: true, pdf: true, email: true },
  { store: "BILLA", photo: true, pdf: true, email: false },
  { store: "dm", photo: true, pdf: true, email: false },
  { store: "Rossmann", photo: true, pdf: true, email: false },
  { store: "Lidl", photo: true, pdf: false, email: false },
  { store: "Netto", photo: true, pdf: false, email: false },
  { store: "SPAR", photo: true, pdf: false, email: false },
  { store: "HOFER", photo: true, pdf: false, email: false },
  { store: "Flink", photo: false, pdf: true, email: true },
] as const;

const METHODS = {
  de: {
    photo: "Kassenbon fotografieren",
    pdf: "eBon als PDF hochladen",
    email: "Per E-Mail weiterleiten",
  },
  en: { photo: "Photograph a receipt", pdf: "Upload a PDF receipt", email: "Forward by email" },
} as const;

async function expectLoaded(logo: Locator) {
  await expect(logo).toBeVisible();
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
}

for (const language of ["de", "en"] as const) {
  test(`the ${language} homepage lists each store under the receipts Speis reads from it`, async ({
    page,
  }) => {
    await openHomepage(page, language === "de" ? "/" : "/en");
    if (language === "de") {
      const read = page.getByRole("list", { name: "Liest Kassenbons von" });
      await expectLoaded(read.getByRole("img", { name: "BILLA" }));
    }
    const guide = page.locator("#ereceipts");
    await expect(guide.locator("details").first()).toContainText("Nahkauf");

    for (const method of ["photo", "pdf", "email"] as const) {
      const title = METHODS[language][method];
      await guide.getByText(title, { exact: true }).click();
      await expect(guide.locator("details[open]")).toHaveCount(1);
      const details = guide.locator("details", { hasText: title });
      for (const { store, ...reads } of ADVERTISED) {
        const logo = details.getByRole("img", { name: store, exact: true, includeHidden: true });
        if (reads[method]) await expectLoaded(logo);
        else await expect(logo, `${store} by ${method}`).toHaveCount(0);
      }
    }
  });
}

for (const language of ["de", "en"] as const) {
  test(`the ${language} sample keeps keyboard focus and respects reduced motion`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openHomepage(page, language === "de" ? "/" : "/en");
    const sample = page.locator(".pantry-slip");
    const toggle = sample.getByRole("button");
    const read = language === "de" ? "Beispielbon einlesen" : "Try sample receipt";
    await expect(toggle).toHaveAccessibleName(read);
    await expect(toggle).toHaveAttribute("aria-controls", "sample-items");
    await toggle.press("Enter");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAccessibleName(language === "de" ? "Bon ansehen" : "Show receipt");
    await expect(sample.locator("[data-tile]")).toHaveCount(3);
    await expect(sample.getByRole("status")).toHaveText(
      language === "de" ? "Beispiel · 3 Artikel im Vorrat" : "Sample · 3 items in stock",
    );
    await expect(sample.locator(".expiry-label")).toHaveText(
      language === "de" ? ["1 Tag", "18 Tage", "Heute"] : ["1 day", "18 days", "Today"],
    );
    await expect(sample.locator("li").first()).toHaveCSS("animation-name", "none");
    await toggle.press("Space");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAccessibleName(read);
    await expect(sample.locator("[data-tile]")).toHaveCount(0);
  });
}
