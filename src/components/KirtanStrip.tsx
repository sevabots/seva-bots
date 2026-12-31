import { ChevronDown, ChevronUp, Pause, Play, Video } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/cn";
import { Select } from "./Select";
import { t } from "@/lib/i18n";

/** SGPC's own live radio from Sri Harmandir Sahib (Shoutcast, AAC+). Nothing is requested until Play; closing the strip or leaving the page stops it. */
export const KIRTAN_STREAMS = {
  high: "https://live.sgpc.net:8443/;",
  low: "https://live.sgpc.net:8442/;",
} as const;
export const KIRTAN_VIDEO_URL = "https://www.youtube.com/channel/UCYn6UEtQ771a_OWSiNBoG8w/live";

type Quality = keyof typeof KIRTAN_STREAMS;
type Phase = "idle" | "connecting" | "playing" | "error";

const STORE_KEY = "sevabots.kirtanStrip";

function readPrefs(): { quality: Quality; collapsed: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as { quality?: string; collapsed?: boolean };
    return { quality: raw.quality === "low" ? "low" : "high", collapsed: raw.collapsed === true };
  } catch {
    return { quality: "high", collapsed: false };
  }
}

function writePrefs(prefs: { quality: Quality; collapsed: boolean }) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be off; the strip still works for this session.
  }
}

/** A cache-busting URL so a reconnect never replays a stale buffer. */
export function streamUrl(quality: Quality, now = Date.now()): string {
  return `${KIRTAN_STREAMS[quality]}?t=${now}`;
}

/** A thin strip with SGPC's live Gurbani Kirtan, so people can listen while their bots work. */
export function KirtanStrip() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [prefs, setPrefs] = useState(readPrefs);
  const [phase, setPhase] = useState<Phase>("idle");

  useEffect(() => writePrefs(prefs), [prefs]);
  useEffect(() => () => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
    }
  }, []);

  const start = (quality: Quality = prefs.quality) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.src = streamUrl(quality);
    setPhase("connecting");
    audio.play().then(() => setPhase("playing")).catch(() => setPhase("error"));
  };
  const stop = () => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    setPhase("idle");
  };
  const playing = phase === "playing" || phase === "connecting";
  const status =
    phase === "playing" ? t("kirtan.playing") : phase === "connecting" ? t("kirtan.connecting") : phase === "error" ? t("kirtan.error") : t("kirtan.hint");

  return (
    <div
      role="region"
      aria-label={t("kirtan.aria")}
      data-testid="kirtan-strip"
      className="flex h-8 shrink-0 items-center gap-2 border-b border-hairline/40 bg-inset/40 px-3 text-[12px] text-ink-secondary"
    >
      <button
        type="button"
        onClick={() => (playing ? stop() : start())}
        aria-label={playing ? t("kirtan.pause") : t("kirtan.play")}
        title={playing ? t("kirtan.pause") : t("kirtan.play")}
        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-white outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        {playing ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
      </button>
      <span className="shrink-0 font-medium text-ink">{t("kirtan.title")}</span>
      {!prefs.collapsed && (
        <>
          <span role="status" aria-live="polite" className={cn("min-w-0 flex-1 truncate", phase === "error" && "text-danger")}>
            {status}
          </span>
          <Select
            aria-label={t("kirtan.quality")}
            value={prefs.quality}
            onChange={(event) => {
              const quality = event.target.value === "low" ? "low" : "high";
              setPrefs((current) => ({ ...current, quality }));
              if (playing) start(quality);
            }}
            size="sm" className="shrink-0"
          >
            <option value="high">{t("kirtan.qualityHigh")}</option>
            <option value="low">{t("kirtan.qualityLow")}</option>
          </Select>
          <a
            href={KIRTAN_VIDEO_URL}
            target="_blank"
            rel="noopener noreferrer"
            title={t("kirtan.video")}
            className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-hairline/50 px-1.5 text-ink outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent/60"
          >
            <Video size={12} aria-hidden="true" />
            {t("kirtan.videoShort")}
          </a>
        </>
      )}
      {prefs.collapsed && <span className="flex-1" />}
      <button
        type="button"
        onClick={() => {
          // Closing the strip also closes the stream.
          if (!prefs.collapsed) stop();
          setPrefs((current) => ({ ...current, collapsed: !current.collapsed }));
        }}
        aria-label={prefs.collapsed ? t("kirtan.expand") : t("kirtan.collapse")}
        title={prefs.collapsed ? t("kirtan.expand") : t("kirtan.collapse")}
        className="flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        {prefs.collapsed ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronUp size={12} aria-hidden="true" />}
      </button>
      <audio
        ref={audioRef}
        preload="none"
        onError={() => setPhase((current) => (current === "idle" ? current : "error"))}
      />
    </div>
  );
}
