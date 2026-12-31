// @vitest-environment happy-dom
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLocale, t } from "@/lib/i18n";
import { en, locales, type LocaleKey } from "@/locales";
import type { AppState, Bot } from "@/state/store";

const fixture = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/store")>()),
  api: fixture.api,
}));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => true, setAdvancedMode: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn(), analyticsEnabled: () => false, setAnalyticsEnabled: vi.fn() }));
vi.mock("@/lib/cloud-guest", () => ({ useCanWriteIn: () => true, useReactor: () => "user", useSpeakerViewer: () => null }));
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./DesktopCapabilities")>()),
  useDesktopCapabilities: () => ({
    capabilities: {
      dictation: { available: false },
      host: { packaged: true, platform: "darwin", label: "macOS" },
      localComputer: { available: true, support: "supported", enabled: true, status: "ready" },
    },
    ready: true,
  }),
}));

const { AppDoctor } = await import("./AppDoctor");
const { PANEL_TABS } = await import("./computer-panel-tabs");
const { WorksOnGrid, worksOnChoices, worksOnHintKey } = await import("./WorksOnGrid");
const { BOT_SECTIONS, sectionLabel } = await import("./bot-settings/sections");
const { BotEditorStore, initialState } = await import("@/state/store");
const { BotSettingsDialog } = await import("./BotSettingsDialog");

afterEach(() => {
  setLocale("en");
  fixture.api.mockReset();
});

function expectPunjabiOnly(rendered: string, keys: readonly LocaleKey[]) {
  for (const key of keys) {
    const english = en[key];
    const punjabi = locales.pa[key];
    expect(punjabi, `missing pa translation for ${key}`).toBeTruthy();
    expect(punjabi, `pa matches en for ${key}`).not.toBe(english);
    expect(rendered, `missing Punjabi for ${key}`).toContain(punjabi!);
    expect(rendered, `leftover English for ${key}: "${english}"`).not.toContain(english);
  }
}

describe("Punjabi rendering of Computer panel, App Doctor, and Bot profile tabs", () => {
  it("renders Computer panel tabs and WorksOnGrid in Punjabi without leftover English", () => {
    setLocale("pa");
    const tabLabels = Object.values(PANEL_TABS).map((tab) => t(tab.label)).join(" | ");
    expectPunjabiOnly(tabLabels, [
      "computer.tab.computer",
      "computer.tab.data",
      "computer.tab.files",
      "computer.tab.browser",
      "computer.tab.routines",
      "computer.tab.android",
    ]);

    const caps = {
      host: { platform: "darwin", label: "macOS", packaged: true },
      windowChrome: "mac-inset",
      dictation: { available: false, engine: "none", onDevice: false },
      localComputer: { available: true, support: "supported", enabled: true, status: "ready" },
    } as DesktopCapabilities;
    const choices = worksOnChoices({ box: { configured: true }, localVm: { mode: "shared", maxInstances: 1 }, features: { browser: true } } as unknown as Parameters<typeof worksOnChoices>[0], caps);
    const hintText = t(worksOnHintKey(undefined, caps));
    const html = `${hintText} ` + renderToStaticMarkup(createElement(WorksOnGrid, {
      options: choices.map(([mode, labelKey, descriptionKey, Icon]) => ({
        mode,
        labelKey,
        descriptionKey,
        Icon,
        selected: mode === null,
        disabled: false,
        issue: false,
        view: { status: "ready", line: "", short: "" } as never,
      })),
      onSelect: () => {},
    }));
    expectPunjabiOnly(html, [
      "computer.worksOnHint",
      "vm.dest.auto",
      "computer.dest.autoDesc",
      "vm.dest.local",
      "computer.dest.localDesc",
      "vm.dest.browser",
      "computer.dest.browserDesc",
      "vm.dest.vm",
      "computer.dest.vmDesc",
      "place.cloud",
      "computer.dest.cloudDesc",
      "vm.dest.off",
      "computer.dest.offDesc",
    ]);
  });

  it("renders all 8 App Doctor server check results in Punjabi without leftover English", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    setLocale("pa");
    fixture.api.mockResolvedValue({
      skipped: [],
      checks: [
        { id: "engines", title: "AI engines", status: "ok", lines: ["Claude: ready, signed in.", "2 other engines are not set up; no bot uses them."] },
        { id: "version", title: "Version", status: "ok", lines: ["This is Seva Bots 0.1.223. Whether a newer one is out could not be checked here; the app checks for updates itself."] },
        { id: "places", title: "Other places", status: "ok", lines: ["The app has listed no other place of this person's."] },
        { id: "disk", title: "Disk", status: "ok", lines: ["120.5 GB free of 500 GB where the data folder is."] },
        { id: "data", title: "Data folder", status: "ok", lines: ["6 checks of the data folder found nothing wrong."] },
        { id: "tools", title: "Tool servers", status: "ok", lines: ["No tool servers are turned on."] },
        { id: "voice", title: "Local voice", status: "ok", lines: ["Local voice is not the selected voice."] },
        { id: "settings", title: "Settings that disagree", status: "ok", lines: ["Nothing disagrees."] },
      ],
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root: Root = createRoot(container);
    try {
      await act(async () => root.render(createElement(AppDoctor)));
      await act(async () => container.querySelector("button")!.click());
      const text = container.textContent ?? "";

      expectPunjabiOnly(text, [
        "settings.doctor.title",
        "settings.doctor.ok",
        "settings.doctor.check.engines",
        "settings.doctor.check.version",
        "settings.doctor.check.places",
        "settings.doctor.check.disk",
        "settings.doctor.check.data",
        "settings.doctor.check.tools",
        "settings.doctor.check.voice",
        "settings.doctor.check.settings",
        "settings.doctor.line.noPlaces",
        "settings.doctor.line.noTools",
        "settings.doctor.line.voiceNotSelected",
        "settings.doctor.line.nothingDisagrees",
      ]);
      expect(text).not.toContain("ready, signed in.");
      expect(text).not.toContain("GB free of");
      expect(text).not.toContain("checks of the data folder found nothing wrong");
      expect(text).not.toContain("Whether a newer one is out");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });

  it("renders App Doctor not-signed-in hint lines in Punjabi with Punjabi Settings menu names", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    setLocale("pa");
    fixture.api.mockResolvedValue({
      skipped: [],
      checks: [
        {
          id: "engines",
          title: "AI engines",
          status: "problem",
          lines: [
            "Claude: not signed in. To fix: sign in with your Claude account in Settings → AI → Providers; a subscription on that account covers it, no API key.",
            "Codex: not signed in. To fix: sign in with your ChatGPT account in Settings → AI → Providers; no API key needed.",
          ],
          instruction: "Open the engine in Settings → AI → Providers: its card says how to install it or sign in.",
        },
      ],
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root: Root = createRoot(container);
    try {
      await act(async () => root.render(createElement(AppDoctor)));
      await act(async () => container.querySelector("button")!.click());
      const text = container.textContent ?? "";

      expect(text).toContain("ਸੈਟਿੰਗਾਂ → ਏ.ਆਈ. → ਪ੍ਰੋਵਾਈਡਰ");
      expect(text).toContain("ਸਾਈਨ ਇਨ ਨਹੀਂ ਹੈ");
      expect(text).toContain("ਠੀਕ ਕਰਨ ਲਈ");
      expect(text).not.toContain("not signed in");
      expect(text).not.toContain("To fix:");
      expect(text).not.toContain("sign in with your");
      expect(text).not.toContain("Settings → AI → Providers");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });

  it("renders Connect Boat first, This Mac, works-on explanations, Show more, No routines yet, and Try asking in Punjabi", () => {
    setLocale("pa");
    const keys: LocaleKey[] = [
      "place.view.ccNeedsKey.short",
      "place.view.ccNeedsKey.line",
      "computer.simple.dest.thisMac",
      "rail.thisMac",
      "place.view.auto.short",
      "place.view.auto.lineDesktop",
      "place.view.local.short",
      "place.view.browser.short",
      "place.view.browser.line",
      "place.view.vm.short",
      "botAccess.cloud.autoTitle",
      "botAccess.cloud.autoDescription",
      "botPanel.showMore",
      "usage.page.more",
      "botPanel.routines.none",
      "botPanel.tryAsking",
    ];
    const rendered = keys.map((key) => t(key)).join(" | ");
    expectPunjabiOnly(rendered, keys);
    const worksOnHeading = t("access.worksOn", { name: "Super Singh", short: t("place.view.ccNeedsKey.short") });
    expect(worksOnHeading).toContain("ਕਿੱਥੇ ਕੰਮ ਕਰਦਾ ਹੈ");
    expect(worksOnHeading).toContain("ਪਹਿਲਾਂ Boat ਜੋੜੋ");
    expect(worksOnHeading).not.toContain("Where Super Singh works");
    expect(worksOnHeading).not.toContain("Connect Boat first");
  });

  it("renders all Bot profile left tabs in Punjabi without leftover English", () => {
    setLocale("pa");
    const bot: Bot = {
      id: "b1",
      threadId: "t1",
      name: "Super Singh",
      title: "Lead",
      description: "",
      soul: "",
      color: "blue",
      notifications: true,
      unread: false,
      busy: false,
      messages: [],
      modelSelection: { instanceId: "claude", model: "sonnet" },
      tasks: [{ threadId: "t1", title: "Main", createdAt: 1, busy: false, activity: "idle", modelSelection: { instanceId: "claude", model: "sonnet" }, approvalMode: "ask" }],
    };
    const state: AppState = {
      ...initialState,
      connected: true,
      hydrated: true,
      selectedId: bot.id,
      bots: [bot],
      settingsOpen: true,
      botSettingsSection: "overview",
      config: {
        ...initialState.config,
        edition: { edition: "oss", features: ["vault"] },
      } as unknown as AppState["config"],
    };
    const value = {
      state,
      dispatch: vi.fn(),
      flushBotPatches: async () => null,
      refreshInstances: async () => {},
      refreshModels: async () => {},
    };
    const html = renderToStaticMarkup(createElement(BotEditorStore, {
      value,
      children: createElement(BotSettingsDialog, { bot }),
    }));
    const allSectionLabels = BOT_SECTIONS.map((s) => sectionLabel(s)).join(" | ");
    expectPunjabiOnly(`${html} ${allSectionLabels}`, [
      "botSettings.sections.overview",
      "botSettings.sections.identity",
      "botSettings.sections.soul",
      "botSettings.sections.skills",
      "botSettings.sections.memory",
      "botPanel.tab.library",
      "botSettings.sections.routines",
      "botSettings.sections.access",
      "botSettings.sections.vault",
      "botSettings.sections.model",
      "botSettings.sections.permissions",
      "botSettings.sections.voice",
      "botSettings.sections.history",
      "botSettings.sections.usage",
    ]);
  });

  it("translates Settings (You and your bots, This app), Chat header quota, and Update notice in Punjabi", () => {
    setLocale("pa");
    const keys: LocaleKey[] = [
      "connectedWorkspaces.localSubtitle",
      "settings.diagnostics.openLogs",
      "newBot.defaults",
      "settings.limits.groupTurn",
      "settings.mcpCalls.title",
      "settings.remoteTeammates.empty",
      "settings.experimental.usbPhoneTakeover",
      "phone.signIn.email",
      "settings.roomTurns.minutes",
      "model.effort.balanced",
      "model.effort.high",
      "voice.playbackRate.default",
    ];
    for (const key of keys) {
      expect(t(key), key).toBe(locales.pa[key]);
      expect(t(key), key).not.toBe(en[key]);
    }
    expect(t("limits.used", { engine: "Claude", percent: 65 })).toBe("Claude: 65% ਵਰਤਿਆ");
    expect(t("limits.resets", { time: "2h" })).toBe("2h ਰੀਸੈੱਟ");
    expect(t("cliUpdateNotice.title", { name: "Kimi Code" })).toBe("Kimi Code ਅੱਪਡੇਟ ਕਰੋ");
  });
});
