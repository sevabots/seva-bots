// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openPlace } from "@/hooks/use-view-history";
import { setLocale } from "@/lib/i18n";
import type { SidebarDensity } from "@/lib/sidebar-preferences";
import { BotEditorStore, initialState, reducer, type AppState, type useStore } from "@/state/store";

const mode = vi.hoisted(() => ({ advanced: false }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => mode.advanced, setAdvancedMode: () => {} }));
import { SidebarFooterNav } from "./SidebarFooterNav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const dispatch = vi.fn();

async function render(density: SidebarDensity = "comfortable", state: Partial<AppState> = {}, rail = false) {
  const store = { state: { ...initialState, ...state }, dispatch } as unknown as ReturnType<typeof useStore>;
  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(createElement(BotEditorStore, { value: store, children: createElement(SidebarFooterNav, { density, rail }) })));
}

const liveBuildRow = () => host.querySelector<HTMLButtonElement>('[data-sidebar-nav="live-build"]');

beforeEach(() => {
  setLocale("en");
  mode.advanced = false;
  dispatch.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Live Build direct sidebar entry", () => {
  it("shows Live Build under Tools in Advanced mode, highlights when open, and dispatches showLiveBuild", async () => {
    mode.advanced = true;
    await render("comfortable", { activeView: "live-build" });
    const button = liveBuildRow();
    expect(button).toBeTruthy();
    expect(button!.textContent).toContain("Live Build");
    expect(button!.getAttribute("aria-current")).toBe("page");
    await act(async () => button!.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "showLiveBuild" });
  });

  it("renders Punjabi label in Advanced mode when locale is pa", async () => {
    mode.advanced = true;
    setLocale("pa");
    await render("comfortable", { activeView: "chat" });
    const button = liveBuildRow();
    expect(button).toBeTruthy();
    expect(button!.textContent).toContain("ਲਾਈਵ ਬਿਲਡ");
    expect(button!.getAttribute("aria-current")).toBeNull();
  });

  it("shows Live Build in Simple mode icon column and opens it", async () => {
    mode.advanced = false;
    await render("icons", { activeView: "chat" });
    const button = liveBuildRow();
    expect(button).toBeTruthy();
    expect(button!.getAttribute("aria-label")).toBe("Live Build");
    await act(async () => button!.click());
    expect(dispatch).toHaveBeenCalledWith({ type: "showLiveBuild" });
  });

  it("switches activeView to live-build in the store and supports view history navigation", () => {
    const next = reducer({ ...initialState, activeView: "chat", computerOpen: true }, { type: "showLiveBuild" });
    expect(next.activeView).toBe("live-build");
    expect(next.computerOpen).toBe(false);

    const navDispatch = vi.fn();
    openPlace(next, navDispatch, { view: "live-build" });
    expect(navDispatch).toHaveBeenCalledWith({ type: "showLiveBuild" });
  });
});
