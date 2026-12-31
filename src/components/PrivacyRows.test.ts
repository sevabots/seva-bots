// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";

const f = vi.hoisted(() => ({ state: { config: { privacy: {} } } as Record<string, unknown>, dispatch: vi.fn() }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: f.state, dispatch: f.dispatch }) }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setLocale("en");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
});

describe("UsageDataRow", () => {
  it("hides the Share usage data row when no analytics token is configured", async () => {
    vi.stubEnv("VITE_ANALYTICS_TOKEN", "");
    const { UsageDataRow } = await import("./PrivacyRows");
    await act(async () => root.render(createElement(UsageDataRow)));
    expect(host.innerHTML).toBe("");
  });

  it("shows the Share usage data row when an analytics token is configured", async () => {
    vi.stubEnv("VITE_ANALYTICS_TOKEN", "phc_test_fake");
    const { UsageDataRow } = await import("./PrivacyRows");
    await act(async () => root.render(createElement(UsageDataRow)));
    expect(host.querySelector('[role="switch"]')).not.toBeNull();
    expect(host.textContent).toContain("Share usage data");
  });
});
