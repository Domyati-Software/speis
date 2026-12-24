import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./support";

const CALLBACK = "https://assistant.example/callback";
const VERIFIER = "speis-pkce-verifier-with-sufficient-entropy-0123456789";

/** Starts the connection the way an assistant does; returns its client id. */
async function openConsent(page: Page): Promise<string> {
  const registered = await page.request.post("/api/oauth/register", {
    data: { client_name: "Claude", redirect_uris: [CALLBACK] },
  });
  const { client_id } = await registered.json();
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
    code_challenge_method: "S256",
  });
  await page.goto(`/oauth/authorize?${query}`);
  return client_id;
}

/** Allows access and returns the key the assistant gets for it. */
async function allow(page: Page, clientId: string): Promise<string> {
  await page.route(`${CALLBACK}**`, (route) => route.fulfill({ body: "connected" }));
  await page.getByRole("button", { name: "Zugriff erlauben" }).click();
  await page.waitForURL(`${CALLBACK}**`);
  const exchanged = await page.request.post("/api/oauth/token", {
    form: {
      grant_type: "authorization_code",
      code: new URL(page.url()).searchParams.get("code") ?? "",
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    },
  });
  return (await exchanged.json()).access_token;
}

/** What the assistant is told when it asks for its households. */
async function reached(page: Page, token: string): Promise<string[]> {
  const response = await page.request.post("/api/mcp", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_households", arguments: {} },
    },
  });
  const { households } = (await response.json()).result.structuredContent;
  return households.map((h: { name: string }) => h.name);
}

test("a member connects an assistant to several households and takes one off again", async ({
  page,
}) => {
  const home = await signIn(page);
  // The consent preselects the household shown last, which is remembered once its page is up.
  await page.waitForFunction((id) => localStorage.getItem("speis.lastHousehold") === id, home);
  const origin = new URL(page.url()).origin;
  const api = { headers: { origin } };
  await page.request.patch(`/api/households/${home}`, { ...api, data: { name: "Zuhause" } });
  for (const name of ["Ferienhaus", "Gartenlaube"]) {
    const created = await page.request.post("/api/households", { ...api, data: { name } });
    expect(created.status()).toBe(201);
  }

  const clientId = await openConsent(page);
  const choice = (name: string) => page.getByRole("checkbox", { name });
  await expect(choice("Zuhause")).toBeChecked();
  await expect(choice("Ferienhaus")).not.toBeChecked();
  await expect(choice("Gartenlaube")).not.toBeChecked();
  await choice("Zuhause").uncheck();
  await expect(page.getByText("Wähle mindestens einen Haushalt.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Zugriff erlauben" })).toBeDisabled();
  await choice("Zuhause").check();
  await choice("Ferienhaus").check();
  const token = await allow(page, clientId);
  expect(await reached(page, token)).toEqual(["Ferienhaus", "Zuhause"]);

  await page.goto(new URL(`/h/${home}/assistant`, origin).href);
  await expect(page.getByText("Ferienhaus · Zuhause")).toBeVisible();
  await page.getByRole("button", { name: "Haushalte ändern: Claude" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("checkbox", { name: "Gartenlaube" }).check();
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(sheet).toBeHidden();
  expect(await reached(page, token)).toEqual(["Ferienhaus", "Gartenlaube", "Zuhause"]);

  await page.getByRole("button", { name: "Claude trennen" }).click();
  await expect(sheet).toContainText(
    "Claude ist auch mit „Ferienhaus“ und „Gartenlaube“ verbunden.",
  );
  await sheet.getByRole("button", { name: "Nur diesen Haushalt entfernen" }).click();
  await expect(
    page.getByText("Die Verbindung „Claude“ hat keinen Zugriff mehr auf „Zuhause“"),
  ).toBeVisible();
  await expect(page.getByText("Noch kein Assistent verbunden.")).toBeVisible();
  expect(await reached(page, token)).toEqual(["Ferienhaus", "Gartenlaube"]);
});
