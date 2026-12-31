import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./EngineUsage", () => ({
  UsageBars: () => null,
  UsageOutline: () => null,
  useEngineUsage: () => null,
}));

const { SimpleModelTrigger } = await import("./ModelPickerTrigger");

describe("Narrow chat header & electron-builder exclusions", () => {
  it("hides thinking ('· Auto') first and shrinks/truncates the plain model button at narrow chathead widths", () => {
    const active = {
      instanceId: "claude",
      driverKind: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      capabilities: { effortLevels: ["low", "medium", "high"] },
      models: {
        default: "sonnet",
        options: [
          {
            id: "sonnet",
            label: "Sonnet 4.6",
            effortLevels: ["low", "medium", "high"],
          },
        ],
      },
    } as never;

    const markup = renderToStaticMarkup(
      createElement(SimpleModelTrigger, {
        active,
        selection: { instanceId: "claude", model: "sonnet" },
        attention: undefined,
        contained: false,
        size: "md",
        plain: true,
        summary: "Claude · Sonnet 4.6 · Auto",
        title: "Claude · Sonnet 4.6 · Auto",
      }),
    );

    const buttonClasses = markup.match(/^<button[^>]*class="([^"]*)"/)![1]!.split(" ");
    expect(buttonClasses).toContain("min-w-0");
    expect(buttonClasses).toContain("shrink");
    expect(buttonClasses).not.toContain("shrink-0");
    expect(buttonClasses).toContain("@max-[30rem]/chathead:px-2");

    // "· Auto" hides first at <= 36rem (576px chat pane, e.g. 1040px window with sidebar + bot profile open)
    const thinkingMatch = markup.match(/<span data-model-thinking(?:="[^"]*")? class="([^"]*)">/);
    expect(thinkingMatch).not.toBeNull();
    expect(thinkingMatch![1]).toContain("@max-[36rem]/chathead:hidden");
    expect(markup).toContain("· Auto");

    // Model label shortens at narrower widths and hides at <= 21rem (336px) so the bot name stays readable
    expect(markup).toContain("@max-[30rem]/chathead:max-w-[100px]");
    expect(markup).toContain("@max-[24rem]/chathead:max-w-[64px]");
    expect(markup).toContain("@max-[21rem]/chathead:hidden");
    expect(markup).toContain('title="Claude · Sonnet 4.6 · Auto"');
  });

  it("switches Simple chathead row to flex and allows controls to shrink at narrow widths without overlapping", () => {
    const chatView = readFileSync(resolve(import.meta.dirname, "ChatView.tsx"), "utf8");
    expect(chatView).toContain("@max-[36rem]/chathead:flex @max-[36rem]/chathead:gap-2");
    expect(chatView).toContain("min-w-0 @max-[36rem]/chathead:shrink @max-[36rem]/chathead:gap-1");
    expect(chatView).toContain("@max-[30rem]/chathead:px-3");
  });

  it("excludes electron/*.node-test.mjs from electron-builder.yml files", () => {
    const yml = readFileSync(resolve(import.meta.dirname, "../../electron-builder.yml"), "utf8");
    const filesSection = yml.slice(yml.indexOf("\nfiles:\n"), yml.indexOf("\nasar:"));
    expect(filesSection).toContain('"!electron/**/*.test.*"');
    expect(filesSection).toContain('"!electron/**/*.node-test.*"');
  });
});
