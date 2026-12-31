// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ open: false, dispatch: vi.fn() }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/store")>()),
  useStore: () => ({ state: { inspectorOpen: fixture.open }, dispatch: fixture.dispatch }),
}));
const { WorkLogButton } = await import("./WorkLogButton");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("opens the work log from the chat header and shows when it is open", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(createElement(WorkLogButton)));
  const button = host.querySelector<HTMLButtonElement>('[data-testid="work-log-button"]')!;
  expect(button.getAttribute("aria-label")).toBe("Work log: every step and command");
  expect(button.getAttribute("aria-pressed")).toBe("false");
  act(() => button.click());
  expect(fixture.dispatch).toHaveBeenCalledWith({ type: "toggleInspector" });
  fixture.open = true;
  act(() => root.render(createElement(WorkLogButton)));
  expect(button.getAttribute("aria-pressed")).toBe("true");
  act(() => root.unmount());
});
