import { describe, expect, it } from "vitest";
import { maskEmail } from "./account";

describe("maskEmail", () => {
  it("keeps the first letter and the whole domain", () => {
    expect(maskEmail("bernd.mueller@gmail.com")).toBe("b•••@gmail.com");
    expect(maskEmail("anna@dev.localhost")).toBe("a•••@dev.localhost");
  });

  it("hides the length of a short name", () => {
    expect(maskEmail("b@gmail.com")).toBe("b•••@gmail.com");
  });

  it("splits at the last @, where the domain starts", () => {
    expect(maskEmail('"x@y"@example.org')).toBe('"•••@example.org');
  });

  it("keeps a first letter outside the basic plane whole", () => {
    expect(maskEmail("😀mail@example.org")).toBe("😀•••@example.org");
  });

  it("masks what it can of an address without a domain", () => {
    expect(maskEmail("bernd")).toBe("b•••");
    expect(maskEmail("@example.org")).toBe("•••@example.org");
    expect(maskEmail("")).toBe("•••");
  });
});
