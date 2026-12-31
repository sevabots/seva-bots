// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { en, locales } from "@/locales";
import type { AppState, Bot, InstanceInfo } from "@/state/store";

vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./DesktopCapabilities")>()),
  useDesktopCapabilities: () => ({
    capabilities: {
      dictation: { available: false },
      host: { packaged: true, platform: "other" },
      localComputer: { available: false },
    },
    ready: true,
  }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/cloud-guest", () => ({ useCanWriteIn: () => true, useReactor: () => "user", useSpeakerViewer: () => null }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => false, setAdvancedMode: vi.fn() }));
vi.mock("./ModelPicker", () => ({ ModelPicker: () => null }));

const { ChatView } = await import("./ChatView");
const { BotEditorStore, initialState } = await import("@/state/store");

const CREATED = new Date(2026, 9, 3, 9, 0).getTime();
const bot: Bot = {
  id: "pepper",
  threadId: "pepper-thread",
  name: "Pepper",
  title: "",
  description: "Runs errands",
  soul: "",
  color: "green",
  notifications: true,
  unread: false,
  busy: false,
  messages: [],
  modelSelection: { instanceId: "test", model: "m" },
  tasks: [{
    threadId: "pepper-thread",
    title: "Thread",
    createdAt: CREATED,
    busy: false,
    activity: "idle",
    modelSelection: { instanceId: "test", model: "m" },
    approvalMode: "ask",
  }],
};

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

describe("Welcome live language switch", () => {
  it("switches Welcome text immediately between English and Punjabi without reload or prop change", () => {
    const state: AppState = {
      ...initialState,
      connected: true,
      selectedId: bot.id,
      bots: [bot],
      instances: [{
        instanceId: "test",
        driverKind: "codex",
        displayName: "Test",
        snapshot: { state: "available" },
        capabilities: { agentsMcp: true, images: true },
      } as InstanceInfo],
    };
    const value = {
      state,
      dispatch: vi.fn(),
      flushBotPatches: async () => null,
      refreshInstances: async () => {},
      refreshModels: async () => {},
    };
    flushSync(() => root.render(createElement(BotEditorStore, { value, children: createElement(ChatView, { bot }) })));

    const welcome = () => document.querySelector<HTMLElement>("[data-chat-welcome]");
    expect(document.documentElement.lang).toBe("en");
    expect(welcome()?.querySelector("h2")?.textContent).toBe(en["chat.welcome.task"]);
    expect(welcome()?.textContent).toContain(en["chat.welcome.compare"]);

    // Switch to Punjabi — Welcome must update immediately without re-mounting or changing props.
    flushSync(() => { setLocale("pa"); });
    expect(document.documentElement.lang).toBe("pa");
    expect(welcome()?.querySelector("h2")?.textContent).toBe(locales.pa["chat.welcome.task"]);
    expect(welcome()?.textContent).toContain(locales.pa["chat.welcome.compare"]);

    // Switch back to English — Welcome must update immediately back to English.
    flushSync(() => { setLocale("en"); });
    expect(document.documentElement.lang).toBe("en");
    expect(welcome()?.querySelector("h2")?.textContent).toBe(en["chat.welcome.task"]);
    expect(welcome()?.textContent).toContain(en["chat.welcome.compare"]);
  });
});
