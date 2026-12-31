import { describe, expect, it } from "vitest";
import { validatePunjabiLocale } from "../../scripts/check-punjabi-locale.mjs";

describe("Punjabi (pa) locale pack", () => {
  it("has valid keys, matching placeholders, non-empty values, and no Devanagari characters", () => {
    const report = validatePunjabiLocale();
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.totalPa).toBeGreaterThan(0);
  });
});
