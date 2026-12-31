// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  api: vi.fn(),
  dispatch: vi.fn(),
  config: {
    doneGate: { enabled: false, verifierBotId: "", maxPerDay: 20, cooldownMinutes: 20, skipBotIds: [] as string[] },
  } as Record<string, unknown>,
  bots: [
    { id: "parakh", name: "Parakh Singh" },
    { id: "super", name: "Super Singh" },
  ],
}));

vi.mock("@/state/store", () => ({ api: (...args: unknown[]) => fixture.api(...args) }));
vi.mock("@/state/store-select", () => ({
  sameFields: () => true,
  useStoreDispatch: () => fixture.dispatch,
  useStoreSelector: (select: (s: { config: typeof fixture.config; bots: typeof fixture.bots }) => unknown) =>
    select({ config: fixture.config, bots: fixture.bots }),
}));

const { DoneGateSettings } = await import("./DoneGateSettings");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  fixture.api.mockReset();
  fixture.dispatch.mockReset();
  fixture.config = { doneGate: { enabled: false, verifierBotId: "", maxPerDay: 20, cooldownMinutes: 20, skipBotIds: [] } };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("DoneGateSettings", () => {
  it("toggles doneGate.enabled and saves via PUT /api/config", async () => {
    const updated = { doneGate: { enabled: true, verifierBotId: "", maxPerDay: 20, cooldownMinutes: 20, skipBotIds: [] } };
    fixture.api.mockResolvedValue(updated);
    act(() => root.render(createElement(DoneGateSettings)));
    expect(host.querySelector("#done-gate-verifier")).toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>("#done-gate-enabled")!;
    await act(async () => toggle.click());
    expect(fixture.api).toHaveBeenCalledWith("/api/config", {
      method: "PUT",
      body: JSON.stringify({ doneGate: { enabled: true, maxPerDay: 20, cooldownMinutes: 20, skipBotIds: [] } }),
    });
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "configStatus", config: updated });
  });

  it("lists bots in the verifier selector and saves verifierBotId", async () => {
    fixture.config = { doneGate: { enabled: true, verifierBotId: "", maxPerDay: 20, cooldownMinutes: 20, skipBotIds: [] } };
    fixture.api.mockResolvedValue({ doneGate: { enabled: true, verifierBotId: "parakh", maxPerDay: 20, cooldownMinutes: 20, skipBotIds: [] } });
    act(() => root.render(createElement(DoneGateSettings)));
    const select = host.querySelector<HTMLSelectElement>("select")!;
    const options = [...select.querySelectorAll("option")].map((o) => o.value);
    expect(options).toEqual(["", "parakh", "super"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "parakh");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(fixture.api).toHaveBeenCalledWith("/api/config", {
      method: "PUT",
      body: JSON.stringify({ doneGate: { enabled: true, maxPerDay: 20, cooldownMinutes: 20, skipBotIds: [], verifierBotId: "parakh" } }),
    });
  });
});
