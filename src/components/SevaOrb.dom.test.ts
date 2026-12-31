// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { ORB_STYLE_KEY, reloadOrbStyle, setOrbStyle } from "@/lib/seva-orbit";

const fx = vi.hoisted(() => ({
  config: { live: { configured: true, provider: "gemini", keySource: "gemini", voice: "", readTypedReplies: true, idleMinutes: 5 } } as Record<string, unknown>,
  api: vi.fn(),
  dispatch: vi.fn(),
}));
vi.mock("@/state/store", async (original) => {
  const actual = await original<typeof import("@/state/store")>();
  return {
    ...actual,
    api: (...args: unknown[]) => fx.api(...args),
    useStore: () => ({ state: { ...actual.initialState, config: fx.config }, dispatch: fx.dispatch }),
  };
});

const { LiveCallSettings } = await import("./LiveCallSettings");
const { SevaOrb } = await import("./SevaOrb");

function makeCanvasContext() {
  const gradient = { addColorStop: vi.fn() };
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    globalAlpha: 1,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  reloadOrbStyle();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  localStorage.clear();
  reloadOrbStyle();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Orbit picker and SevaOrb rendering lifecycle", () => {
  it("shows Seven's sphere (default), Seva orb and Orbit in call settings, remembers selection, and updates SevaOrb", () => {
    const ctx = makeCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

    flushSync(() => root.render(createElement("div", null,
      createElement(SevaOrb, { state: "listening" }),
      createElement(LiveCallSettings, { onClose: vi.fn() }),
    )));

    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Orb look"]')!;
    expect(select).not.toBeNull();
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ["mesh", "Seven's sphere"],
      ["seva", "Seva orb"],
      ["orbit", "Orbit"],
    ]);
    expect(select.value).toBe("mesh");
    expect(host.querySelector("canvas")?.getAttribute("data-orb-style")).toBe("mesh");

    // Pick Seva orb
    select.value = "seva";
    flushSync(() => {
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(localStorage.getItem(ORB_STYLE_KEY)).toBe("seva");
    expect(host.querySelector("canvas")?.getAttribute("data-orb-style")).toBe("seva");

    // Remount after restart (reloadOrbStyle reads from localStorage)
    flushSync(() => root.unmount());
    expect(reloadOrbStyle()).toBe("seva");
    root = createRoot(host);
    flushSync(() => root.render(createElement(LiveCallSettings, { onClose: vi.fn() })));
    const remounted = host.querySelector<HTMLSelectElement>('select[aria-label="Orb look"]')!;
    expect(remounted.value).toBe("seva");
  });

  it("honours reduced motion by drawing once without looping and stops drawing when hidden", () => {
    const ctx = makeCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

    let reducedMatches = true;
    const mediaListeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", () => ({
      get matches() { return reducedMatches; },
      addEventListener: (_: string, fn: () => void) => mediaListeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => mediaListeners.delete(fn),
    }));

    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const cancelSpy = vi.fn((id: number) => { rafQueue.delete(id); });
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", cancelSpy);

    const io: { cb?: (entries: IntersectionObserverEntry[]) => void } = {};
    vi.stubGlobal("IntersectionObserver", class {
      constructor(cb: (entries: IntersectionObserverEntry[]) => void) { io.cb = cb; }
      observe() {}
      disconnect() {}
    });

    setOrbStyle("orbit");
    flushSync(() => root.render(createElement(SevaOrb, { state: "listening" })));

    // First frame scheduled; run it under reduced motion -> draws once and does NOT schedule another frame
    expect(rafQueue.size).toBe(1);
    const first = [...rafQueue.values()][0]!;
    rafQueue.clear();
    first(100);
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(rafQueue.size).toBe(0);

    // State change triggers one redraw under reduced motion
    flushSync(() => root.render(createElement(SevaOrb, { state: "thinking" })));
    expect(rafQueue.size).toBe(1);
    const second = [...rafQueue.values()][0]!;
    rafQueue.clear();
    second(200);
    expect(ctx.clearRect).toHaveBeenCalledTimes(2);
    expect(rafQueue.size).toBe(0);

    // Turn off reduced motion -> loops via rAF
    reducedMatches = false;
    for (const fn of mediaListeners) fn();
    expect(rafQueue.size).toBe(1);
    const third = [...rafQueue.values()][0]!;
    rafQueue.clear();
    third(300);
    expect(ctx.clearRect).toHaveBeenCalledTimes(3);
    expect(rafQueue.size).toBe(1);

    // Hide call screen via IntersectionObserver -> cancels rAF and stops drawing
    io.cb?.([{ isIntersecting: false } as IntersectionObserverEntry]);
    expect(cancelSpy).toHaveBeenCalled();
    expect(rafQueue.size).toBe(0);

    // Become visible again, then hide via document.hidden -> stops drawing
    io.cb?.([{ isIntersecting: true } as IntersectionObserverEntry]);
    expect(rafQueue.size).toBe(1);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(rafQueue.size).toBe(0);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  });
});
