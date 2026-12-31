// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveBuildProjectState } from "../../shared/live-build";

const listeners = new Set<(frame: unknown) => void>();
const send = (frame: unknown) => { for (const listener of [...listeners]) listener(frame); };
const calls: { path: string; init?: RequestInit }[] = [];
let projectBody: LiveBuildProjectState | null = null;

vi.mock("@/state/store", async (original) => ({
  ...await original<typeof import("@/state/store")>(),
  useStore: () => ({ state: { bots: [] }, dispatch: vi.fn() }),
}));
vi.mock("@/lib/live-events", () => ({
  listenLiveFrames: (listener: { onFrame: (frame: unknown) => void }) => { listeners.add(listener.onFrame); return () => { listeners.delete(listener.onFrame); }; },
}));
vi.mock("@/state/api", () => ({
  api: async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    if (path === "/api/live-build") return { projects: projectBody ? [{ id: projectBody.id, name: projectBody.name, root: projectBody.root, kind: projectBody.kind }] : [] };
    if (path === "/api/live-build/projects") return { project: projectBody };
    if (init?.method === "DELETE") { projectBody = null; return { ok: true }; }
    return { project: projectBody };
  },
}));

import { LiveBuildPanel } from "./LiveBuildPanel";

const project = (patch: Partial<LiveBuildProjectState> = {}): LiveBuildProjectState => ({
  id: "0123456789ab", name: "demo", root: "/tmp/demo", kind: "web", revisions: [], changes: [], activity: [],
  onScreen: null, candidate: null, lastError: null, previewOrigin: "http://127.0.0.1:5555", ios: null, ...patch,
}) as LiveBuildProjectState;

let host: HTMLElement; let root: Root;
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const mount = async () => { flushSync(() => root.render(createElement(LiveBuildPanel))); await settle(); };

beforeEach(() => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host); calls.length = 0; projectBody = null; localStorage.clear(); });
afterEach(() => { flushSync(() => root.unmount()); host.remove(); });

describe("Live Build panel", () => {
  it("is idle until a folder is chosen: it asks for one and builds nothing", async () => {
    await mount();
    expect(host.textContent).toContain("No project open");
    expect(host.querySelector("iframe")).toBeNull();
    expect(calls.map((c) => c.path)).toEqual(["/api/live-build"]);
    expect((host.querySelector("button[type=submit]") as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens the typed folder through the owner route", async () => {
    await mount();
    const input = host.querySelector("input") as HTMLInputElement;
    projectBody = project();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(input, " /tmp/demo ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    (host.querySelector("form") as HTMLFormElement).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    const open = calls.find((c) => c.path === "/api/live-build/projects");
    expect(open?.init?.method).toBe("POST");
    expect(JSON.parse(String(open?.init?.body))).toEqual({ root: "/tmp/demo" });
    expect(host.querySelector("[data-testid=livebuild-onscreen]")).not.toBeNull();
  });

  it("shows a failed build with the version still on screen, then recovers on the next good one", async () => {
    projectBody = project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, lastError: { revision: "r2bbbbbbbbbb", message: "Unexpected token" } as never });
    await mount();
    expect(host.querySelector("[data-testid=livebuild-error]")?.textContent).toContain("Unexpected token");
    expect(host.querySelector("[data-testid=livebuild-error]")?.textContent).toContain("Still on screen");
    expect(listeners.size).toBe(1);
    await settle(); await settle();
    flushSync(() => send({ kind: "livebuild", project: project({ onScreen: "r3cccccccccc", previewOrigin: null, lastError: null }) }));
    await settle();
    expect(host.querySelector("[data-testid=livebuild-error]")).toBeNull();
    expect(host.textContent).toContain("On screen: r3ccccc");
  });

  // The preview frame itself is not exercised in the failure test: happy-dom throws when it appends a frame with a new address.
  it("puts the preview in a sandboxed frame on 127.0.0.1", async () => {
    projectBody = project({ onScreen: "r1aaaaaaaaaa" });
    await mount();
    const frame = host.querySelector("iframe");
    expect(frame?.getAttribute("src")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/p\//);
    expect(frame?.getAttribute("sandbox")).toBeTruthy();
  });

  const step = (state: string, log = "") => ({ state, log, command: "npm run build" });
  const rev = (id: string, build: ReturnType<typeof step>, test = step("queued")) => ({ id, at: 1, parent: null, changeIds: [], botNames: [], summary: "", build, test, shown: false });

  it("opens the output area by itself while a step runs and shows the lines so far", async () => {
    projectBody = project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, revisions: [rev("r2bbbbbbbbbb", step("running", "compiling a.ts\n"))] as never });
    await mount(); await settle(); await settle();
    const out = host.querySelector("[data-testid=livebuild-terminal-output]");
    expect(out?.textContent).toContain("compiling a.ts");
    expect(out?.textContent).toContain("$ npm run build");
    flushSync(() => send({ kind: "livebuild", project: project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, revisions: [rev("r2bbbbbbbbbb", step("running", "compiling a.ts\ncompiling b.ts\n"))] as never }) }));
    await settle();
    expect(host.querySelector("[data-testid=livebuild-terminal-output]")?.textContent).toContain("compiling b.ts");
    // There is no command input in it.
    expect(host.querySelector("[data-testid=livebuild-terminal] input, [data-testid=livebuild-terminal] textarea")).toBeNull();
  });

  it("stays closed when nothing is building, and a hand-closed area stays closed while the same step runs", async () => {
    projectBody = project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, revisions: [rev("r1aaaaaaaaaa", step("passed", "done\n"))] as never });
    await mount(); await settle(); await settle();
    expect(host.querySelector("[data-testid=livebuild-terminal-output]")).toBeNull();
    flushSync(() => send({ kind: "livebuild", project: project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, revisions: [rev("r2bbbbbbbbbb", step("running", "x\n"))] as never }) }));
    await settle();
    expect(host.querySelector("[data-testid=livebuild-terminal-output]")).not.toBeNull();
    (host.querySelector("[data-testid=livebuild-terminal] button") as HTMLButtonElement).click();
    await settle();
    expect(host.querySelector("[data-testid=livebuild-terminal-output]")).toBeNull();
    flushSync(() => send({ kind: "livebuild", project: project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, revisions: [rev("r2bbbbbbbbbb", step("running", "x\ny\n"))] as never }) }));
    await settle();
    expect(host.querySelector("[data-testid=livebuild-terminal-output]")).toBeNull();
  });

  it("follows the last line, and leaves the owner where they scrolled to", async () => {
    projectBody = project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, revisions: [rev("r2bbbbbbbbbb", step("running", "one\n"))] as never });
    await mount(); await settle(); await settle();
    const out = () => host.querySelector("[data-testid=livebuild-terminal-output]") as HTMLElement;
    expect(out()).not.toBeNull();
    for (const [name, value] of [["scrollHeight", 1000], ["clientHeight", 100]] as const) Object.defineProperty(out(), name, { configurable: true, value });
    flushSync(() => send({ kind: "livebuild", project: project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, revisions: [rev("r2bbbbbbbbbb", step("running", "one\ntwo\n"))] as never }) }));
    await settle();
    expect(out().scrollTop).toBeGreaterThanOrEqual(900);
    out().scrollTop = 100; // the owner scrolls up
    out().dispatchEvent(new Event("scroll"));
    flushSync(() => send({ kind: "livebuild", project: project({ onScreen: "r1aaaaaaaaaa", previewOrigin: null, revisions: [rev("r2bbbbbbbbbb", step("running", "one\ntwo\nthree\n"))] as never }) }));
    await settle();
    expect(out().scrollTop).toBe(100);
  });

  it("offers Undo and Go back to this version, posting to /:id/restore and updating state", async () => {
    projectBody = project({
      onScreen: "r1aaaaaaaaaa",
      previewOrigin: null,
      lastError: { revision: "r2bbbbbbbbbb", message: "SyntaxError", at: 2 },
      revisions: [
        rev("r2bbbbbbbbbb", step("failed", "SyntaxError")),
        rev("r1aaaaaaaaaa", step("passed", "ok")),
      ] as never,
    });
    await mount();
    // Undo targets the last working version on screen when the latest revision failed.
    const undoBtn = host.querySelector("[data-testid=livebuild-undo]") as HTMLButtonElement;
    expect(undoBtn).not.toBeNull();
    projectBody = project({
      onScreen: "r1aaaaaaaaaa",
      candidate: "r3cccccccccc",
      previewOrigin: null,
      lastError: null,
      revisions: [
        rev("r3cccccccccc", step("passed", "ok")),
        rev("r2bbbbbbbbbb", step("failed", "SyntaxError")),
        rev("r1aaaaaaaaaa", step("passed", "ok")),
      ] as never,
    });
    undoBtn.click();
    await settle();
    const restoreCall = calls.find((c) => c.path === "/api/live-build/0123456789ab/restore");
    expect(restoreCall?.init?.method).toBe("POST");
    expect(JSON.parse(String(restoreCall?.init?.body))).toEqual({ revision: "r1aaaaaaaaaa" });
    expect(host.querySelector("[data-testid=livebuild-error]")).toBeNull();

    // Opening Changes shows "Go back to this version" on earlier revisions (not on the latest one).
    (host.querySelector("[data-testid=livebuild-changes-toggle]") as HTMLButtonElement).click();
    await settle();
    const restoreButtons = [...host.querySelectorAll<HTMLButtonElement>("[data-testid=livebuild-restore]")];
    expect(restoreButtons.length).toBe(2);
    restoreButtons[1]!.click();
    await settle();
    const restoreCalls = calls.filter((c) => c.path === "/api/live-build/0123456789ab/restore");
    expect(restoreCalls.length).toBe(2);
    expect(JSON.parse(String(restoreCalls[1]!.init?.body))).toEqual({ revision: "r1aaaaaaaaaa" });
  });

  it("shows a clear non-black recovery state when an iOS build fails with no working frame yet", async () => {
    projectBody = project({
      kind: "ios",
      previewOrigin: null,
      onScreen: null,
      lastError: { revision: "r1aaaaaaaaaa", message: "xcodebuild failed: cannot find 'foo' in scope", at: 1 },
      revisions: [rev("r1aaaaaaaaaa", step("failed", "cannot find 'foo' in scope"))] as never,
      ios: {
        udid: "SIM-1", deviceName: "iPhone 17", runtime: "iOS 27.2", scheme: "App", bundleId: "com.example.app",
        state: "failed", revision: "r1aaaaaaaaaa", message: "xcodebuild failed: cannot find 'foo' in scope", input: "available",
      },
    });
    await mount();
    const stage = host.querySelector("[data-testid=livebuild-ios-stage]") as HTMLElement;
    expect(stage).not.toBeNull();
    expect(stage.className).not.toContain("bg-black");
    expect(stage.className).toContain("bg-card");
    const failed = host.querySelector("[data-testid=livebuild-ios-failed]") as HTMLElement;
    expect(failed).not.toBeNull();
    expect(failed.textContent).toContain("iPhone build failed");
    expect(failed.textContent).toContain("cannot find 'foo' in scope");
    const retryBtn = host.querySelector("[data-testid=livebuild-ios-retry]") as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();
    retryBtn.click();
    await settle();
    const rebuildCall = calls.find((c) => c.path === "/api/live-build/0123456789ab/rebuild");
    expect(rebuildCall?.init?.method).toBe("POST");
    expect(JSON.parse(String(rebuildCall?.init?.body))).toEqual({ revision: "r1aaaaaaaaaa" });
  });

  it("keeps the last good iPhone frame on screen when a later iOS build fails, instead of going black", async () => {
    const origFetch = globalThis.fetch;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;
    const revoked: string[] = [];
    globalThis.fetch = vi.fn(async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { status: 200 })) as never;
    URL.createObjectURL = vi.fn(() => `blob:ios-frame-${++seq}`);
    URL.revokeObjectURL = vi.fn((u: string) => { revoked.push(u); });
    try {
      projectBody = project({
        kind: "ios",
        previewOrigin: null,
        onScreen: "r1aaaaaaaaaa",
        revisions: [rev("r1aaaaaaaaaa", step("passed", "ok"))] as never,
        ios: {
          udid: "SIM-1", deviceName: "iPhone 17", runtime: "iOS 27.2", scheme: "App", bundleId: "com.example.app",
          state: "running", revision: "r1aaaaaaaaaa", message: "com.example.app on iPhone 17", input: "available",
        },
      });
      await mount();
      let firstImg: HTMLImageElement | null = null;
      for (let i = 0; i < 20 && !firstImg; i++) {
        await settle();
        firstImg = host.querySelector("[data-testid=livebuild-ios-screen]");
      }
      expect(firstImg).not.toBeNull();
      const keptUrl = firstImg!.getAttribute("src")!;
      expect(keptUrl).toMatch(/^blob:ios-frame-/);

      // Next build fails: the screen must keep showing the last good frame with a status banner, not drop to black.
      flushSync(() => send({
        kind: "livebuild",
        project: project({
          kind: "ios",
          previewOrigin: null,
          onScreen: "r1aaaaaaaaaa",
          lastError: { revision: "r2bbbbbbbbbb", message: "xcodebuild failed: syntax error", at: 2 },
          revisions: [rev("r2bbbbbbbbbb", step("failed", "syntax error")), rev("r1aaaaaaaaaa", step("passed", "ok"))] as never,
          ios: {
            udid: "SIM-1", deviceName: "iPhone 17", runtime: "iOS 27.2", scheme: "App", bundleId: "com.example.app",
            state: "failed", revision: "r2bbbbbbbbbb", message: "xcodebuild failed: syntax error", input: "available",
          },
        }),
      }));
      await settle();
      const afterImg = host.querySelector("[data-testid=livebuild-ios-screen]") as HTMLImageElement;
      expect(afterImg).not.toBeNull();
      expect(afterImg.getAttribute("src")).toMatch(/^blob:ios-frame-/);
      expect(host.querySelector("[data-testid=livebuild-ios-status]")?.textContent).toContain("r1aaaaa");
      expect(host.querySelector("[data-testid=livebuild-ios-retry]")).not.toBeNull();
    } finally {
      globalThis.fetch = origFetch;
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});

