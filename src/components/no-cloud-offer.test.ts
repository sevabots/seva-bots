// @vitest-environment happy-dom
// Seva Bots has no Cloud, plans, sponsors or trial. With the app's own (built-in) brand, the first chat shows no step,
// chip or line about them, in Simple and in Advanced mode, and no promotion switch brings them back.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setWelcomingBot, stageIntro } from "@/lib/default-bot";
import { setLocale } from "@/lib/i18n";
import type { Bot, InstanceInfo, Message } from "@/state/store";

const f = vi.hoisted(() => ({ state: {} as Record<string, unknown>, advanced: false }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: f.state, dispatch: vi.fn() }), api: async () => ({}) }));
vi.mock("@/lib/connected-apps", () => ({ preloadConnectedApps: async () => ({ services: {}, authoritative: true }) }));
vi.mock("./bot-settings/useBotApps", () => ({ loadAppCards: async () => new Map() }));
vi.mock("./Avatar", () => ({ BotAvatar: () => null }));
vi.mock("./mascot-clock", () => ({ usePrefersReducedMotion: () => true }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => f.advanced }));
vi.mock("./onboarding/ConnectAi", () => ({ ConnectAiDialog: () => null }));
vi.mock("./onboarding/welcome-ai", () => ({ useWelcomeAi: () => null }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/setup-import", () => ({ localSetupImport: () => false, setupImportApi: {}, detectSetupWithin: () => ({ found: Promise.resolve(null), cancel: () => {} }) }));
const { HelperIntro } = await import("./HelperIntro");
const { promotionsEnabled } = await import("@/lib/feature-flags");
const { modelgoOfferable } = await import("@/lib/modelgo-offer");
const { MODELGO_URL } = await import("../../shared/modelgo");
const { brandStatus } = await import("@/lib/brand");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const OFFER_WORDS = /Seva Bots Cloud|\bCloud\b|free trial|\btrial\b|per month|\/month|\$\s?\d|\d\s?USD|\bplans?\b|upgrade|sponsor|ModelGo/i;
const claude = (ready: boolean): InstanceInfo => ({ instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude",
  snapshot: { state: ready ? "available" : "unavailable", authenticated: ready }, models: { default: "m", options: [] } });
const maus: Bot = { id: "maus", threadId: "t", name: "Seva Bots", title: "", description: "", notifications: true, color: "chrome", unread: false,
  modelSelection: { instanceId: "claude", model: "m" }, messages: [], defaultBot: {}, chiefOfStaff: true };
const intro: Message = { id: "intro", role: "bot", kind: "options", at: 1, helperIntro: true, text: "Hey! I'm Seva Bots. I'm new here.",
  card: { title: "Hey! I'm Seva Bots. I'm new here.", subtitle: "", options: ["What are my bots up to?"] } };

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  setLocale("en");
  stageIntro("maus"); setWelcomingBot(null);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("our own brand, a new install", () => {
  it("is the built-in brand, which hides every offer", () => {
    expect(brandStatus().source).toBe("file");
    for (const config of [null, {}, { features: {} }, { features: { promotions: true } }]) expect(promotionsEnabled(config as never), JSON.stringify(config)).toBe(false);
    expect(modelgoOfferable(null)).toBe(false);
  });

  for (const advanced of [false, true]) for (const ready of [false, true]) {
    it(`the first chat (${advanced ? "Advanced" : "Simple"}, AI ${ready ? "connected" : "not connected"}) offers no Cloud, price, trial or sponsor`, async () => {
      f.advanced = advanced;
      f.state = { bots: [maus], instances: [claude(ready)], config: { profile: { name: "" }, features: { promotions: true } } };
      await act(async () => { root.render(createElement(HelperIntro, { botId: "maus", threadId: "t", message: intro, answered: false })); });
      for (let i = 0; i < 6; i++) await act(async () => {});
      expect(host.textContent!.length).toBeGreaterThan(20);
      expect(host.querySelector('[data-helper-step="cloud"], [data-helper-chip="cloud"]')).toBeNull();
      expect(host.textContent).not.toMatch(OFFER_WORDS);
    });
  }

  it("the provider link carries no tracking or sponsorship parameter", () => {
    expect(new URL(MODELGO_URL).search).toBe("");
    expect(MODELGO_URL).not.toMatch(/utm_|openmausbot|sponsor|campaign/i);
  });
});
