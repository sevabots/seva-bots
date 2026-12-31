// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KIRTAN_STREAMS, KIRTAN_VIDEO_URL, KirtanStrip, streamUrl } from "./KirtanStrip";
import { t } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("KirtanStrip", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("points at SGPC's own live streams and channel", () => {
    expect(KIRTAN_STREAMS.high).toBe("https://live.sgpc.net:8443/;");
    expect(KIRTAN_STREAMS.low).toBe("https://live.sgpc.net:8442/;");
    expect(KIRTAN_VIDEO_URL).toBe("https://www.youtube.com/channel/UCYn6UEtQ771a_OWSiNBoG8w/live");
  });

  it("adds a fresh cache-buster so a reconnect never replays an old buffer", () => {
    expect(streamUrl("low", 42)).toBe("https://live.sgpc.net:8442/;?t=42");
    expect(streamUrl("high", 7)).toBe("https://live.sgpc.net:8443/;?t=7");
  });

  it("renders idle with a labelled play button, quality choice and video link, and loads nothing until play", () => {
    const markup = renderToStaticMarkup(createElement(KirtanStrip));
    expect(markup).toContain(`aria-label="${t("kirtan.aria")}"`);
    expect(markup).toContain(`aria-label="${t("kirtan.play")}"`);
    expect(markup).toContain(t("kirtan.title"));
    expect(markup).toContain(t("kirtan.hint"));
    expect(markup).toContain(`>${t("kirtan.qualityHigh")}<`);
    expect(markup).toContain(`>${t("kirtan.qualityLow")}<`);
    expect(markup).toContain(`href="${KIRTAN_VIDEO_URL}"`);
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain('preload="none"');
    expect(markup).not.toMatch(/<audio[^>]*src=/);
  });

  it("never auto-plays on mount, plays only on user click, and stops on pause or collapse", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

    await act(async () => root.render(createElement(KirtanStrip)));

    const audio = host.querySelector("audio")!;
    expect(playSpy).not.toHaveBeenCalled();
    expect(audio.getAttribute("src")).toBeNull();

    // Changing quality while idle does not start playback
    const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${t("kirtan.quality")}"]`)!;
    await act(async () => {
      select.value = "low";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(playSpy).not.toHaveBeenCalled();
    expect(audio.getAttribute("src")).toBeNull();

    // Clicking Play starts the selected stream
    const playBtn = host.querySelector<HTMLButtonElement>(`button[aria-label="${t("kirtan.play")}"]`)!;
    await act(async () => playBtn.click());
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(audio.getAttribute("src")).toMatch(/^https:\/\/live\.sgpc\.net:8442\/;\?t=\d+$/);

    // Switching quality while playing switches to high stream
    await act(async () => {
      select.value = "high";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(playSpy).toHaveBeenCalledTimes(2);
    expect(audio.getAttribute("src")).toMatch(/^https:\/\/live\.sgpc\.net:8443\/;\?t=\d+$/);

    // Collapsing while playing stops and clears src
    const collapseBtn = host.querySelector<HTMLButtonElement>(`button[aria-label="${t("kirtan.collapse")}"]`)!;
    await act(async () => collapseBtn.click());
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    expect(audio.getAttribute("src")).toBeNull();
  });
});
