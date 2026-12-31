// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { en, locales } from "@/locales";
import type { AppState } from "@/state/store";

vi.mock("@/lib/analytics", () => ({
  analyticsConfigured: () => false,
  setEmailGateDone: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/lib/usage-data", () => ({
  offTheGrid: () => true,
  settleAnalyticsChoice: vi.fn(),
  usageDataForcedBy: () => null,
  usageDataOn: () => false,
}));
vi.mock("@/lib/default-bot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/default-bot")>()),
  useViewerEmail: () => null,
}));

const { WelcomeFlow } = await import("./WelcomeFlow");
const { BotEditorStore, initialState } = await import("@/state/store");

let root: Root;

beforeAll(() => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })),
  );
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

beforeEach(() => {
  localStorage.clear();
  setLocale("en");
});

afterEach(() => {
  setLocale("en");
});

afterAll(() => {
  root.unmount();
  vi.unstubAllGlobals();
});

describe("WelcomeFlow live language switch", () => {
  it("switches Welcome text immediately between English and Punjabi without reload", () => {
    const state: AppState = {
      ...initialState,
      connected: true,
      hydrated: true,
      instances: [{
        instanceId: "claude-1",
        driverKind: "claude",
        displayName: "Claude",
        snapshot: { state: "unavailable" },
        capabilities: { agentsMcp: true, images: true },
        authentication: { mode: "oauth", signedIn: false },
      } as unknown as AppState["instances"][number]],
    };
    const value = {
      state,
      dispatch: vi.fn(),
      flushBotPatches: async () => null,
      refreshInstances: async () => {},
      refreshModels: async () => {},
    };
    flushSync(() => root.render(createElement(BotEditorStore, {
      value,
      children: createElement(WelcomeFlow, { onDone: vi.fn(), embedded: true }),
    })));

    const title = () => document.querySelector<HTMLElement>("#welcome-title")?.textContent ?? "";
    const body = () => document.body.textContent ?? "";

    expect(document.documentElement.lang).toBe("en");
    expect(title()).toBe(en["onboarding.welcome.title"].replace("{app}", "Seva Bots"));
    expect(body()).toContain(en["onboarding.welcome.connect"]);

    // Switch to Punjabi — Welcome text must update immediately without reload.
    flushSync(() => { setLocale("pa"); });
    expect(document.documentElement.lang).toBe("pa");
    expect(title()).toBe(locales.pa["onboarding.welcome.title"]!.replace("{app}", "Seva Bots"));
    expect(body()).toContain(locales.pa["onboarding.welcome.connect"]!);

    // Switch back to English — Welcome text must update immediately back to English.
    flushSync(() => { setLocale("en"); });
    expect(document.documentElement.lang).toBe("en");
    expect(title()).toBe(en["onboarding.welcome.title"].replace("{app}", "Seva Bots"));
    expect(body()).toContain(en["onboarding.welcome.connect"]);
  });
});
