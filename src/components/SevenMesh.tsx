import { useEffect, useRef } from "react";
import type { OrbState } from "@/lib/seva-orb";
import { createMeshSystem, drawMesh, stepMesh } from "@/lib/seven-mesh";

const FRAME_MS = 24; // about 40 a second: smooth, and light on a 16 GB Mac

/** Seven's mesh over the whole call screen. Stops while hidden; one still frame when the person asks for less motion. */
export function SevenMesh({ state }: { state: OrbState }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(state);
  const redraw = useRef<() => void>(() => {});
  current.current = state;
  useEffect(() => {
    const element = canvas.current, context = element?.getContext("2d");
    if (!element || !context) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const mesh = createMeshSystem();
    let frame = 0, last = 0;
    const draw = (now: number) => {
      frame = 0;
      if (document.hidden) { last = 0; return; }
      if (reduced.matches || !last || now - last >= FRAME_MS) {
        const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
        last = now;
        const ratio = Math.min(devicePixelRatio || 1, 2), w = element.clientWidth || 1, h = element.clientHeight || 1;
        if (element.width !== Math.round(w * ratio) || element.height !== Math.round(h * ratio)) {
          element.width = Math.round(w * ratio); element.height = Math.round(h * ratio);
        }
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        // The call gives no loudness, only who is speaking: a gentle made-up swell keeps the sphere alive meanwhile.
        const talking = current.current === "speaking" || current.current === "user-speaking";
        const level = talking ? 0.35 + 0.25 * Math.sin(now / 170) * Math.sin(now / 410) : 0;
        stepMesh(mesh, dt, current.current, level, reduced.matches);
        drawMesh(context, mesh, w, h, reduced.matches);
      }
      if (!reduced.matches) frame = requestAnimationFrame(draw);
    };
    const resume = () => { cancelAnimationFrame(frame); last = 0; frame = requestAnimationFrame(draw); };
    redraw.current = () => { if (reduced.matches) resume(); };
    document.addEventListener("visibilitychange", resume);
    reduced.addEventListener("change", resume);
    addEventListener("resize", resume);
    resume();
    return () => {
      redraw.current = () => {};
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", resume);
      reduced.removeEventListener("change", resume);
      removeEventListener("resize", resume);
    };
  }, []);
  useEffect(() => redraw.current(), [state]);
  return <canvas ref={canvas} data-orb-style="mesh" aria-hidden="true" className="absolute inset-0 h-full w-full" />;
}
