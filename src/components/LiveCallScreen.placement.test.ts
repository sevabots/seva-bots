import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("the Live call screen", () => {
  it("covers the conversation: mounted after the composer dock closes, not inside its short, click-through strip", () => {
    const chat = read("./ChatView.tsx");
    const screen = chat.indexOf("<LiveCallScreen bot={bot} />");
    expect(screen).toBeGreaterThan(chat.indexOf("<ChatWelcomeStarters bot={bot}"));
    expect(chat.slice(chat.lastIndexOf("</div>", screen), screen).trim()).toBe("</div>");
    expect(chat.slice(screen, chat.indexOf("</GlassScrollFrame>", screen)).trim()).toBe("<LiveCallScreen bot={bot} />");
  });

  it("keeps its own dark page and a solid red hang-up in every theme", () => {
    const view = read("./CallView.tsx");
    const part = view.slice(view.indexOf("export function LiveCallScreen"), view.indexOf("export function CallOverlay"));
    expect(part).toContain("bg-[#0b0d14]");
    expect(part).toMatch(/data-live-hang-up=""[^>]*bg-\[#d92d20\]/);
  });
});
