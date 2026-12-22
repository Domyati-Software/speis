import { expect, test } from "@playwright/test";
import { signIn } from "./support";

test("assistant overview matches guide order and leads with the grocery photo", async ({
  page,
}) => {
  const home = await signIn(page);
  await page.goto(`/h/${home}/intelligence`);
  await page.getByRole("link", { name: "Zur Anleitung" }).click();
  await expect(page.locator("article h3").first()).toHaveText("Einkauf per Foto eintragen");
  const icons = (selector: string) =>
    page
      .locator(`${selector} img[src^="/assistant-icons/"]`)
      .evaluateAll((images) => images.map((image) => image.getAttribute("src")));
  const guideIcons = await icons("summary");
  expect(guideIcons).toHaveLength(3);
  expect(await icons("li")).toEqual(guideIcons);
  await page.getByText("Eine andere App verbinden").click();
  await expect(page.getByRole("button", { name: "Link kopieren", exact: true })).toBeVisible();
});

const cases = [
  {
    title: "Gemini verbinden",
    setup: "https://gemini.google.com/apps",
    chat: "https://gemini.google.com/app",
    missing: "Du siehst „+ Custom“ nicht?",
    question: "Was brauche ich, um das Gericht aus diesem YouTube-Video nachzukochen?",
    extra: "https://www.youtube.com/shorts/cXJ_b1STUcI",
    copyStep: 1,
  },
  {
    title: "ChatGPT verbinden",
    setup: "https://chatgpt.com/plugins",
    chat: "https://chatgpt.com/",
    missing: "Die Option fehlt?",
    question: "Was kann ich damit heute Abend kochen?",
    copyStep: 2,
  },
  {
    title: "Claude Code verbinden",
    setup: "https://claude.ai/plugins",
    chat: "https://claude.ai/new",
    missing: "Dein Menü sieht anders aus?",
    question: "in den nächsten drei Tagen aufbrauchen",
    copyStep: 1,
  },
];

for (const guide of cases) {
  test(guide.title, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const home = await signIn(page);
    await page.goto(`/h/${home}/assistant`);
    const desktop = page
      .getByText("Für die Einrichtung brauchst du einen Computer.", { exact: true })
      .filter({ visible: true });
    await expect(desktop).toHaveCount(1);
    await page.getByText(guide.title, { exact: true }).click();
    await expect(desktop).toHaveCount(2);
    const steps = page.locator("details[open] > ol > li");
    await expect(steps).toHaveCount(5);
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await steps
      .nth(guide.copyStep - 1)
      .getByRole("button", { name: "Link kopieren" })
      .click();
    await expect.poll(clipboard).toBe(new URL("/api/mcp", page.url()).href);
    await expect(steps.getByRole("link").first()).toHaveAttribute("href", guide.setup);
    await page.getByText(guide.missing).click();
    await expect(steps.locator("details a")).toBeVisible();
    const shots = steps.locator("img");
    await expect(shots).toHaveCount(3);
    for (const shot of await shots.all()) {
      await shot.scrollIntoViewIfNeeded();
      await expect(shot).toBeVisible();
      await expect(shot).not.toHaveJSProperty("naturalWidth", 0);
    }
    await expect(steps.last().getByRole("link")).toHaveAttribute("href", guide.chat);
    await steps.getByRole("button", { name: "Frage kopieren" }).click();
    await expect.poll(clipboard).toContain(guide.question);
    if (guide.extra) expect(await clipboard()).toContain(guide.extra);
  });
}
