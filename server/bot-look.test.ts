import { describe, expect, it } from "vitest";

import { SINGH_BODY_IDS } from "../shared/singh-bodies.ts";
import { freshLook, STARTER_COLORS } from "./bot-look.ts";

describe("a new bot's first look", () => {
  it("is one of our own Singh/Kaur sprites (never the chief's), never a metal colour", () => {
    expect(STARTER_COLORS).not.toContain("silver");
    expect(STARTER_COLORS).not.toContain("chrome");
    for (const roll of [0, 0.5, 0.999]) {
      const body = freshLook([], () => roll).mascotBody;
      expect(SINGH_BODY_IDS).toContain(body);
      expect(body).not.toBe("sujan_singh");
    }
  });

  it("picks its colour at random, preferring one no bot here wears yet", () => {
    expect(freshLook([], () => 0).color).not.toBe(freshLook([], () => 0.999).color);
    const worn = [{ color: "red" as const }, { color: "blue" as const }];
    for (const roll of [0, 0.3, 0.6, 0.999]) expect(["red", "blue"]).not.toContain(freshLook(worn, () => roll).color);
  });
});
