// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AppDoctor } from "./AppDoctor";
const fixture = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", () => ({ api: fixture.api }));
let root: Root;
let container: HTMLDivElement;
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); fixture.api.mockReset(); });
async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(AppDoctor)));
}
it("runs the server's setup check on click and shows each outcome", async () => {
  fixture.api.mockResolvedValue({ skipped: [], checks: [
    { id: "engines", title: "AI engines", status: "ok", lines: ["Claude: ready."] },
    { id: "disk", title: "Disk", status: "problem", lines: ["0.4 GB free."], instruction: "Free some space." },
    { id: "voice", title: "Local voice", status: "failed", lines: ["The check itself failed."] },
  ] });
  await render(); expect(fixture.api).not.toHaveBeenCalled();
  expect(container.querySelector("button")?.textContent).toBe("Check my setup");
  await act(async () => container.querySelector("button")!.click());
  expect(fixture.api).toHaveBeenCalledWith("/api/doctor");
  expect(container.textContent).toContain("OK · AI engines: Claude: ready.");
  expect(container.textContent).toContain("Needs you · Disk: 0.4 GB free. Free some space.");
  expect(container.textContent).toContain("Needs you · Local voice: The check itself failed.");
});
it("shows a plain error when the check cannot run", async () => {
  fixture.api.mockRejectedValue(Error("offline")); await render();
  await act(async () => container.querySelector("button")!.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not check your setup. Try again.");
  expect(container.querySelector("button")?.disabled).toBe(false);
});
