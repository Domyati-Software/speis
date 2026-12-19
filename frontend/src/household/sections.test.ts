import { describe, expect, it } from "vitest";
import { isPageSection, PAGES, SECTIONS } from "./sections";

describe("household settings sections", () => {
  it("registers the MCP AI assistant page under the household group", () => {
    expect(isPageSection("mcp")).toBe(true);
    expect(PAGES.mcp.group).toBe("household");
    expect(PAGES.mcp.title).toBe("household.mcp.title");
    expect(SECTIONS.some((section) => section.id === "mcp")).toBe(true);
  });
});
