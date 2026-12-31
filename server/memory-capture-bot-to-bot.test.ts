// Bot-to-bot work must be learnable without letting a bot's words pass as the Person's.
//
// The bots' traffic in this app became almost entirely hand-offs between bots ("[From @X (bot) · assignment …]").
// Before this file, the capture prompt asked only for the Person's preferences/facts, and the bot's own text was
// accepted when it was written the way a person's turn is written — so a whole week of work filed nothing, while the
// nightly tidy kept draining MEMORY.md into topic files and left it looking empty.
import { describe, expect, it } from "vitest";

import { botHandoff, capturePrompt, newCandidates, parseCandidates, statedInConversation, type Candidate, type CaptureTurn } from "./memory-capture.ts";

const TODAY = "2026-12-02";
const HANDOFF = "[From @S. Sujaan Singh (bot) · assignment 7168d20c-f401-458c-8c29-9673] please verify the build";
const TURNS: CaptureTurn[] = [{ person: HANDOFF, bot: "Build verified: 42 tests passed, exit 0." }];
const HUMAN: CaptureTurn[] = [{ person: "I moved to Lyon last week, and I always want terse replies.", bot: "Noted." }];

const candidate = (patch: Partial<Candidate>): Candidate => ({ text: "The person lives in Lyon.", kind: "fact", aboutUser: false, ...patch });

describe("bot hand-offs are recognised", () => {
  it("sees the wrapper another bot's task arrives in", () => {
    expect(botHandoff(HANDOFF)).toBe(true);
    expect(botHandoff("  [From @Gyan Singh (bot) · consultation 3d82] check the ledger")).toBe(true);
  });

  it("never mistakes a person for a bot", () => {
    expect(botHandoff("I moved to Lyon last week.")).toBe(false);
    expect(botHandoff("[From @S. Sujaan Singh] please verify the build")).toBe(false);
  });
});

describe("the evidence gate stays human-only", () => {
  it("refuses a preference whose evidence is only a bot's hand-off words", () => {
    const pref = candidate({ text: "The person prefers terse replies.", kind: "preference", evidence: "please verify the build" });
    expect(statedInConversation(pref, TURNS, false)).toBe(false);
  });

  it("still accepts the same kind of preference from the Person's own words", () => {
    const pref = candidate({ text: "The person wants terse replies.", kind: "preference", evidence: "I always want terse replies" });
    expect(statedInConversation(pref, HUMAN, false)).toBe(true);
  });

  it("accepts a verified outcome and a decision from a bot hand-off", () => {
    const outcome = candidate({ text: "The build passed 42 tests with exit 0.", kind: "outcome", evidence: "Build verified: 42 tests passed, exit 0." });
    const decision = candidate({ text: "The team decided the build must pass 42 tests before hand-off.", kind: "decision" });
    expect(statedInConversation(outcome, TURNS, false)).toBe(true);
    expect(statedInConversation(decision, TURNS, false)).toBe(true);
  });
});

describe("the capture prompt asks for bot-to-bot outcomes", () => {
  it("tells the model that a [From @… (bot)] line is another bot, and to keep only outcomes and decisions", () => {
    const prompt = capturePrompt({ botName: "Dhyan", turns: TURNS, notebook: "", today: TODAY });
    expect(prompt).toContain("Bot-to-bot work");
    expect(prompt).toMatch(/kind .?outcome/i);
    expect(prompt).toMatch(/never a preference/i);
  });

  it("parses the outcome and decision kinds the prompt now asks for", () => {
    const answer = JSON.stringify({
      facts: [
        { text: "The build passed 42 tests with exit 0.", kind: "outcome", confidence: 0.9 },
        { text: "The team decided the build must pass 42 tests before hand-off.", kind: "decision", confidence: 0.9 },
        { text: "An invented claim with no evidence.", kind: "not-a-kind", confidence: 0.9 },
      ],
    });
    const parsed = parseCandidates(answer, TODAY);
    expect(parsed.map((item) => item.kind)).toEqual(["outcome", "decision"]);
  });

  it("drops a fact the notebook already holds, so repeated work files nothing new", () => {
    const fact = candidate({ text: "The build passed 42 tests with exit 0." });
    expect(newCandidates([fact], "")).toHaveLength(1);
    expect(newCandidates([fact, fact], "")).toHaveLength(1);
  });
});
