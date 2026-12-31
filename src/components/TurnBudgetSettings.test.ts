// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  api: vi.fn(),
  dispatch: vi.fn(),
  config: {
    turnBudget: { enabled: false, ownerMax: 3_000_000, autoMax: 1_500_000, warnAtPercent: 70 },
  } as Record<string, unknown>,
}));

vi.mock("@/state/store", () => ({ api: (...args: unknown[]) => fixture.api(...args) }));
vi.mock("@/state/store-select", () => ({
  sameFields: () => true,
  useStoreDispatch: () => fixture.dispatch,
  useStoreSelector: (select: (s: { config: typeof fixture.config }) => unknown) => select({ config: fixture.config }),
}));

const { TurnBudgetSettings } = await import("./TurnBudgetSettings");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  fixture.api.mockReset();
  fixture.dispatch.mockReset();
  fixture.config = { turnBudget: { enabled: false, ownerMax: 3_000_000, autoMax: 1_500_000, warnAtPercent: 70 } };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("TurnBudgetSettings", () => {
  it("toggles turnBudget.enabled and saves via PUT /api/config", async () => {
    const updated = { turnBudget: { enabled: true, ownerMax: 3_000_000, autoMax: 1_500_000, warnAtPercent: 70 } };
    fixture.api.mockResolvedValue(updated);
    act(() => root.render(createElement(TurnBudgetSettings)));
    expect(host.querySelector("#turn-budget-owner-max")).toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>("#turn-budget-enabled")!;
    await act(async () => toggle.click());
    expect(fixture.api).toHaveBeenCalledWith("/api/config", {
      method: "PUT",
      body: JSON.stringify({ turnBudget: updated.turnBudget }),
    });
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "configStatus", config: updated });
  });

  it("shows caps and warning percent when enabled, and validates bounds", async () => {
    fixture.config = { turnBudget: { enabled: true, ownerMax: 3_000_000, autoMax: 1_500_000, warnAtPercent: 70 } };
    fixture.api.mockResolvedValue({ turnBudget: { enabled: true, ownerMax: 4_000_000, autoMax: 1_500_000, warnAtPercent: 70 } });
    act(() => root.render(createElement(TurnBudgetSettings)));
    const owner = host.querySelector<HTMLInputElement>("#turn-budget-owner-max")!;
    expect(owner.value).toBe("3000000");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(owner, "100");
      owner.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => owner.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("50,000");
    expect(fixture.api).not.toHaveBeenCalled();

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(owner, "4000000");
      owner.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => owner.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(fixture.api).toHaveBeenCalledWith("/api/config", {
      method: "PUT",
      body: JSON.stringify({ turnBudget: { enabled: true, ownerMax: 4_000_000, autoMax: 1_500_000, warnAtPercent: 70 } }),
    });
  });
});
