import { useEffect, useRef } from "react";
import { orbitColor, orbParams, type OrbState } from "@/lib/seva-orb";
import {
  createOrbitSystem,
  FROZEN_ORBIT_TIME,
  hexToRgb,
  mixToWhite50,
  ORBIT_SEGMENTS,
  orbitPlaneBasis,
  orbitShapeTime,
  projectOrbitPoint,
  stepOrbitSystem,
  useOrbStyle,
  type OrbitSystem,
  type OrbStyleId,
} from "@/lib/seva-orbit";

function drawOrbitFrame(
  context: CanvasRenderingContext2D,
  system: OrbitSystem,
  size: number,
  timestamp: number,
  reduced: boolean,
  state: OrbState,
  level: number,
  dt: number,
): void {
  const time = reduced ? 0 : timestamp / 1000;
  const params = orbParams(state, level, time);
  const [cr, cg, cb] = hexToRgb(orbitColor(state));
  const [lr, lg, lb] = mixToWhite50([cr, cg, cb]);
  const center = size / 2;
  const R = params.radius * size * 0.58;
  const intensity = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  const breathe = (Math.sin(time * 1.4) + 1) / 2;

  stepOrbitSystem(system, dt, reduced ? 0 : timestamp, state, reduced);

  // Ambient halo behind the orbits
  const halo = context.createRadialGradient(center, center, 0, center, center, R * 4.2);
  halo.addColorStop(0, `rgba(${cr},${cg},${cb},${0.16 + intensity * 0.12})`);
  halo.addColorStop(0.5, `rgba(${cr},${cg},${cb},0.05)`);
  halo.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  context.fillStyle = halo;
  context.beginPath();
  context.arc(center, center, R * 4.2, 0, Math.PI * 2);
  context.fill();

  const t = reduced ? FROZEN_ORBIT_TIME : timestamp / 1000;
  const tSh = orbitShapeTime(t, reduced);
  const morph = reduced ? 0.35 : system.morph;
  const spd = system.speed;

  context.lineCap = "round";

  const usePath2D = typeof Path2D !== "undefined";
  for (let k = 0; k < system.os.length; k++) {
    const o = system.os[k]!;
    const { u, v } = orbitPlaneBasis(o.n);
    const rad = system.radii[k]! * R;
    const off = system.centers[k]!;
    if (usePath2D) {
      const front = new Path2D();
      const back = new Path2D();
      let px = 0;
      let py = 0;
      let pf = true;
      let started = false;
      for (let j = 0; j <= ORBIT_SEGMENTS; j++) {
        const a = (2 * Math.PI * j) / ORBIT_SEGMENTS;
        const pt = projectOrbitPoint(o, a, rad, R, off, morph, tSh, center, center, u, v);
        if (started) {
          const target = pf ? front : back;
          target.moveTo(px, py);
          target.lineTo(pt.qx, pt.qy);
        }
        px = pt.qx;
        py = pt.qy;
        pf = pt.front;
        started = true;
      }
      context.lineWidth = 1.2;
      context.strokeStyle = `rgba(${lr},${lg},${lb},0.28)`;
      context.stroke(back);
      context.lineWidth = 5; // a wide faint pass under the line makes it glow without a costly blur
      context.strokeStyle = `rgba(${cr},${cg},${cb},0.16)`;
      context.stroke(front);
      context.lineWidth = 1.5;
      context.strokeStyle = `rgba(${lr},${lg},${lb},0.85)`;
      context.stroke(front);
    } else {
      context.lineWidth = 1.5;
      context.strokeStyle = `rgba(${lr},${lg},${lb},0.85)`;
      context.beginPath();
      for (let j = 0; j <= ORBIT_SEGMENTS; j++) {
        const a = (2 * Math.PI * j) / ORBIT_SEGMENTS;
        const pt = projectOrbitPoint(o, a, rad, R, off, morph, tSh, center, center, u, v);
        if (j === 0) context.moveTo(pt.qx, pt.qy);
        else context.lineTo(pt.qx, pt.qy);
      }
      context.stroke();
    }
  }

  // Soft glowing core at the centre of the orbits
  const coreR = R * (0.52 + breathe * 0.1 + intensity * 0.1);
  const mglow = context.createRadialGradient(center, center, coreR * 0.1, center, center, coreR * 2.6);
  mglow.addColorStop(0, `rgba(${cr},${cg},${cb},0.34)`);
  mglow.addColorStop(0.5, `rgba(${cr},${cg},${cb},0.10)`);
  mglow.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  context.fillStyle = mglow;
  context.beginPath();
  context.arc(center, center, coreR * 2.6, 0, Math.PI * 2);
  context.fill();

  const heart = context.createRadialGradient(center, center, 0, center, center, coreR);
  heart.addColorStop(0, "rgba(255,255,255,0.96)");
  heart.addColorStop(0.4, "rgba(255,255,255,0.72)");
  heart.addColorStop(0.75, `rgba(${cr},${cg},${cb},0.35)`);
  heart.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
  context.fillStyle = heart;
  context.beginPath();
  context.arc(center, center, coreR, 0, Math.PI * 2);
  context.fill();

  // Sparkles: bright stars travelling along their orbit's deformed curve
  for (const st of system.stars) {
    const o = system.os[st.orbit]!;
    const { u, v } = orbitPlaneBasis(o.n);
    const rad = system.radii[st.orbit]! * R;
    const off = system.centers[st.orbit]!;
    const a = st.off + (reduced ? 0 : t * o.spin * spd);
    const pt = projectOrbitPoint(o, a, rad, R, off, morph, tSh, center, center, u, v);
    const depth = Math.max(0, Math.min(1, (pt.z + 1) / 2));
    const alpha = 0.25 + 0.75 * depth;
    const twk = reduced ? 1 : 0.7 + 0.3 * Math.sin(t * 3.1 + st.off * 5);
    const starSize = st.size * (0.8 + 0.6 * depth) * pt.s;

    const glow = context.createRadialGradient(pt.qx, pt.qy, 0, pt.qx, pt.qy, starSize * 5);
    glow.addColorStop(0, `rgba(255,255,255,${0.5 * alpha * twk})`);
    glow.addColorStop(0.35, `rgba(${lr},${lg},${lb},${0.25 * alpha * twk})`);
    glow.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = glow;
    context.beginPath();
    context.arc(pt.qx, pt.qy, starSize * 5, 0, Math.PI * 2);
    context.fill();

    const cl = starSize * 3.2 * twk;
    context.strokeStyle = `rgba(255,255,255,${0.55 * alpha * twk})`;
    context.lineWidth = 0.7;
    context.beginPath();
    context.moveTo(pt.qx - cl, pt.qy);
    context.lineTo(pt.qx + cl, pt.qy);
    context.moveTo(pt.qx, pt.qy - cl);
    context.lineTo(pt.qx, pt.qy + cl);
    context.stroke();

    context.fillStyle = `rgba(255,255,255,${Math.min(1, 0.6 + 0.4 * alpha)})`;
    context.beginPath();
    context.arc(pt.qx, pt.qy, starSize, 0, Math.PI * 2);
    context.fill();
  }
}

export function SevaOrb({
  state,
  level = 0,
  size = 220,
  style,
}: {
  state: OrbState;
  level?: number;
  size?: number;
  style?: OrbStyleId;
}) {
  const rememberedStyle = useOrbStyle();
  const activeStyle = style ?? rememberedStyle;
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef({ state, level, style: activeStyle });
  const redraw = useRef<() => void>(() => {});
  const orbitRef = useRef<OrbitSystem | null>(null);
  current.current = { state, level, style: activeStyle };

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let visible = true;
    let lastTimestamp = 0;
    let wasReduced = reduced.matches;
    if (!orbitRef.current) orbitRef.current = createOrbitSystem(reduced.matches);

    const draw = (timestamp: number) => {
      frame = 0;
      if (document.hidden || !visible) {
        lastTimestamp = 0;
        return;
      }
      const ratio = Math.min(devicePixelRatio || 1, 3);
      const pixels = Math.round(size * ratio);
      if (element.width !== pixels) {
        element.width = pixels;
        element.height = pixels;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, size, size);

      if (reduced.matches !== wasReduced) {
        wasReduced = reduced.matches;
        orbitRef.current = createOrbitSystem(reduced.matches);
      }

      if (current.current.style === "orbit") {
        const dt = lastTimestamp ? Math.min(0.05, Math.max(0, (timestamp - lastTimestamp) / 1000)) : 0.016;
        lastTimestamp = timestamp;
        drawOrbitFrame(context, orbitRef.current!, size, timestamp, reduced.matches, current.current.state, current.current.level, dt);
      } else {
        lastTimestamp = 0;
        const time = reduced.matches ? 0 : timestamp / 1000;
        const params = orbParams(current.current.state, current.current.level, time);
        const radius = size * params.radius;
        const center = size / 2;
        const glow = context.createRadialGradient(center, center, radius * 0.2, center, center, radius * 2.2);
        glow.addColorStop(0, `${params.color}80`);
        glow.addColorStop(1, `${params.color}00`);
        context.fillStyle = glow;
        context.fillRect(0, 0, size, size);
        context.strokeStyle = params.color;
        context.lineWidth = 2;
        context.beginPath();
        context.arc(center, center, radius, 0, Math.PI * 2);
        context.stroke();
        for (let i = 0; i < params.particles; i++) {
          const angle = (i / params.particles) * Math.PI * 2 + time * params.spin;
          const orbit = radius * (1.3 + 0.2 * Math.sin(i * 2.4 + time));
          context.fillStyle = i % 2 ? params.color : "#ff9933";
          context.globalAlpha = 0.4 + (i % 5) / 10;
          context.beginPath();
          context.arc(center + Math.cos(angle) * orbit, center + Math.sin(angle) * orbit, 1.2, 0, Math.PI * 2);
          context.fill();
        }
        context.globalAlpha = 1;
      }

      if (!reduced.matches) frame = requestAnimationFrame(draw);
    };

    const resume = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (document.hidden || !visible) {
        lastTimestamp = 0;
        return;
      }
      frame = requestAnimationFrame(draw);
    };
    redraw.current = resume;
    const observer = typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(([entry]) => {
          visible = entry?.isIntersecting ?? true;
          resume();
        });
    observer?.observe(element);
    document.addEventListener("visibilitychange", resume);
    reduced.addEventListener("change", resume);
    resume();
    return () => {
      redraw.current = () => {};
      observer?.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", resume);
      reduced.removeEventListener("change", resume);
    };
  }, [size]);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) redraw.current();
  }, [state, level, activeStyle]);

  return (
    <canvas
      ref={canvas}
      width={size}
      height={size}
      data-orb-style={activeStyle}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
}
