import type { TFunction } from "i18next";

export function givenName(displayName: string) {
  const first = displayName.trim().split(/\s+/, 1)[0];
  return first && !first.includes("@") ? first : null;
}

export function householdName(displayName: string, t: TFunction): string {
  const firstName = givenName(displayName);
  if (firstName) {
    const name = t("flows.welcome.personalName", { firstName });
    if (Array.from(name).length <= 60) return name;
  }
  return t("flows.welcome.defaultName");
}
