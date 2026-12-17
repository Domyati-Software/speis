import { expect, it } from "vitest";
import { createI18n } from "../i18n";
import { householdName } from "./householdName";

it("uses the first name and the selected welcome language", () => {
  expect(householdName("  Alex  Smith ", createI18n("en").t)).toBe("Alex's Home");
  expect(householdName("Anne-Marie Meyer", createI18n("de").t)).toBe("Anne-Marie's Zuhause");
});

it("keeps a valid default for missing, email-only or oversized names", () => {
  const { t } = createI18n("en");
  expect(householdName(" ", t)).toBe("Home");
  expect(householdName("alex@example.org", t)).toBe("Home");
  expect(householdName("a".repeat(56), t)).toBe("Home");
});
