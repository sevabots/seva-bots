import { useSyncExternalStore } from "react";
import type { OrbState } from "./seva-orb";

export const ORB_STYLE_IDS = ["mesh", "orbit", "seva"] as const;
export type OrbStyleId = (typeof ORB_STYLE_IDS)[number];

export const ORB_STYLE_KEY = "seva-orb-style";
export const FROZEN_ORBIT_TIME = 3.7;
export const ORBIT_SEGMENTS = 180;
export const ORBIT_CAMERA_DIST = 3.2;

export function parseOrbStyle(value: string | null | undefined): OrbStyleId {
  return value === "seva" || value === "orbit" ? value : "mesh"; // Seven's mesh is the owner's choice of default
}

export function readOrbStyle(): OrbStyleId {
  try {
    return parseOrbStyle(globalThis.localStorage?.getItem(ORB_STYLE_KEY));
  } catch {
    return "mesh";
  }
}

let currentStyle: OrbStyleId = readOrbStyle();
const styleWatchers = new Set<() => void>();

export function orbStyle(): OrbStyleId {
  return currentStyle;
}

export function setOrbStyle(next: OrbStyleId): void {
  const normalized = parseOrbStyle(next);
  if (normalized === currentStyle) return;
  currentStyle = normalized;
  try {
    globalThis.localStorage?.setItem(ORB_STYLE_KEY, normalized);
  } catch {
  }
  for (const fn of Array.from(styleWatchers)) fn();
}

export function reloadOrbStyle(): OrbStyleId {
  currentStyle = readOrbStyle();
  for (const fn of Array.from(styleWatchers)) fn();
  return currentStyle;
}

export function useOrbStyle(): OrbStyleId {
  return useSyncExternalStore(
    (fn) => {
      styleWatchers.add(fn);
      return () => styleWatchers.delete(fn);
    },
    () => currentStyle,
    () => currentStyle,
  );
}

export type Vec3 = [number, number, number];

export interface OrbitHarmonic {
  k: number;
  a0: number;
  w1: number;
  p1: number;
  w2: number;
  p2: number;
  pw: number;
  pp: number;
}

export interface OrbitLiftHarmonic {
  m: number;
  b0: number;
  w: number;
  p: number;
  qw: number;
  qp: number;
}

export interface OrbitLine {
  n: Vec3;
  spin: number;
  r0: number;
  brA: number;
  brW: number;
  brP: number;
  ax: Vec3;
  tw: number;
  hs: OrbitHarmonic[];
  ls: OrbitLiftHarmonic[];
  cAmp: number;
  cW: Vec3;
  cP: Vec3;
}

export interface OrbitSparkle {
  orbit: number;
  off: number;
  size: number;
}

export interface OrbitSystem {
  os: OrbitLine[];
  stars: OrbitSparkle[];
  normals: Vec3[];
  spins: number[];
  radii: number[];
  centers: Vec3[];
  speed: number;
  speedTarget: number;
  morph: number;
  engineLevel: number;
  reduced: boolean;
}

/** Seeded PRNG ported verbatim from 7 Live (M16d/M16e). */
export function mulberry32(seed: number): () => number {
  let s = seed;
  return function () {
    s |= 0;
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function orbitShapeTime(t: number, reduced: boolean): number {
  return reduced ? FROZEN_ORBIT_TIME : t;
}

export function orbitHarmAmp(h: OrbitHarmonic, t: number): number {
  return h.a0 * Math.max(0.05, Math.min(1.15,
    0.55 + 0.5 * Math.sin(h.w1 * t + h.p1) + 0.35 * Math.sin(h.w2 * t + h.p2)));
}

export function orbitHarmPhase(h: OrbitHarmonic, t: number): number {
  return h.pp + h.pw * t;
}

export function orbitLiftAmp(l: OrbitLiftHarmonic, t: number): number {
  return l.b0 * (0.6 + 0.4 * Math.sin(l.w * t + l.p));
}

export function orbitLiftPhase(l: OrbitLiftHarmonic, t: number): number {
  return l.qp + l.qw * t;
}

/** Radius shape factor at loop angle th (1 = circle), clamped positive. */
export function orbitShapeAt(o: OrbitLine, th: number, morph: number, t: number): number {
  let s = 0;
  let sumA = 0;
  for (const h of o.hs) {
    const a = orbitHarmAmp(h, t);
    s += a * Math.cos(h.k * th + orbitHarmPhase(h, t));
    sumA += a;
  }
  const maxPoss = sumA * morph;
  const scale = maxPoss > 0.3 ? 0.3 / maxPoss : 1;
  return Math.max(0.45, 1 + morph * s * scale);
}

/** Out-of-plane lift at loop angle th, in mesh radii. */
export function orbitLiftAt(o: OrbitLine, th: number, morph: number, t: number): number {
  let s = 0;
  let sumB = 0;
  for (const l of o.ls) {
    const b = orbitLiftAmp(l, t);
    s += b * Math.sin(l.m * th + orbitLiftPhase(l, t));
    sumB += b;
  }
  const maxPoss = sumB * morph;
  const scale = maxPoss > 0.25 ? 0.25 / maxPoss : 1;
  return morph * s * scale;
}

/** Small slow centre wander (per-axis amplitude cAmp, |offset| < 0.2). */
export function orbitCenterAt(o: OrbitLine, t: number): Vec3 {
  return [
    o.cAmp * Math.sin(o.cW[0] * t + o.cP[0]),
    o.cAmp * Math.sin(o.cW[1] * t + o.cP[1]),
    o.cAmp * Math.sin(o.cW[2] * t + o.cP[2]),
  ];
}

export function createOrbitSystem(reduced = false): OrbitSystem {
  const N = 7;
  const rr = mulberry32(77);
  const ga = Math.PI * (3 - Math.sqrt(5));
  const TAU = Math.PI * 2;
  const pick = (pool: number[], n: number): number[] => {
    const c = [...pool];
    const out: number[] = [];
    while (out.length < n && c.length) out.push(c.splice(Math.floor(rr() * c.length), 1)[0]!);
    return out;
  };
  const os: OrbitLine[] = [];
  for (let i = 0; i < N; i++) {
    const y = (i + 0.5) / N;
    const rxy = Math.sqrt(Math.max(0, 1 - y * y));
    const th = ga * i;
    let ax: Vec3 = [rr() - 0.5, rr() - 0.5, rr() - 0.5];
    const al = Math.hypot(ax[0], ax[1], ax[2]) || 1;
    ax = [ax[0] / al, ax[1] / al, ax[2] / al];
    const boost = i === 0 ? 1.5 : 1;
    const hs: OrbitHarmonic[] = pick([2, 3, 4, 5], 3 + (rr() < 0.5 ? 1 : 0)).map((k) => ({
      k,
      a0: (0.12 + rr() * 0.07) * boost,
      w1: 0.05 + rr() * 0.20,
      p1: rr() * TAU,
      w2: 0.05 + rr() * 0.20,
      p2: rr() * TAU,
      pw: 0.15 + rr() * 0.20,
      pp: rr() * TAU,
    }));
    const ls: OrbitLiftHarmonic[] = pick([2, 3], 2).map((m) => ({
      m,
      b0: 0.10 + rr() * 0.08,
      w: 0.05 + rr() * 0.20,
      p: rr() * TAU,
      qw: 0.08 + rr() * 0.14,
      qp: rr() * TAU,
    }));
    os.push({
      n: [rxy * Math.cos(th), y, rxy * Math.sin(th)],
      spin: (i % 2 ? -1 : 1) * (0.08 + rr() * 0.12),
      r0: 1.2 + rr() * 0.6,
      brA: 0.04 + rr() * 0.025,
      brW: 0.3 + rr() * 0.2,
      brP: rr() * TAU,
      ax,
      tw: 0.05 + rr() * 0.10,
      hs,
      ls,
      cAmp: 0.06 + rr() * 0.05,
      cW: [0.05 + rr() * 0.06, 0.05 + rr() * 0.06, 0.05 + rr() * 0.06],
      cP: [rr() * TAU, rr() * TAU, rr() * TAU],
    });
  }
  const stars: OrbitSparkle[] = [];
  for (let k = 0; k < 9; k++) {
    stars.push({ orbit: k % N, off: rr() * TAU, size: 0.8 + rr() * 0.7 });
  }
  const t0 = orbitShapeTime(0, reduced);
  return {
    os,
    stars,
    normals: os.map((o) => [o.n[0], o.n[1], o.n[2]]),
    spins: os.map((o) => o.spin),
    radii: os.map((o) => o.r0),
    centers: os.map((o) => orbitCenterAt(o, t0)),
    speed: 1,
    speedTarget: 1,
    morph: 0.35,
    engineLevel: 0,
    reduced,
  };
}

export function orbitProfile(system: OrbitSystem, index: number, samples: number, timeSec: number): number[] {
  const o = system.os[index]!;
  const t = orbitShapeTime(timeSec, system.reduced);
  const m = system.reduced ? 0.35 : system.morph;
  const rs: number[] = [];
  for (let j = 0; j < samples; j++) rs.push(orbitShapeAt(o, 2 * Math.PI * j / samples, m, t));
  const mean = rs.reduce((a, b) => a + b, 0) / samples || 1;
  return rs.map((r) => r / mean);
}

export function orbitLift(system: OrbitSystem, index: number, samples: number, timeSec: number): number[] {
  const o = system.os[index]!;
  const t = orbitShapeTime(timeSec, system.reduced);
  const m = system.reduced ? 0.35 : system.morph;
  const out: number[] = [];
  for (let j = 0; j < samples; j++) out.push(orbitLiftAt(o, 2 * Math.PI * j / samples, m, t));
  return out;
}

export function orbitEngineTarget(state: OrbState): number {
  return state === "thinking" || state === "connecting" ? 1 : 0;
}

export function stepOrbitSystem(
  system: OrbitSystem,
  dt: number,
  nowMs: number,
  state: OrbState,
  reduced = system.reduced,
  explicitEngineLevel?: number,
): void {
  system.reduced = reduced;
  if (reduced) {
    system.speed = 1;
    return;
  }
  if (explicitEngineLevel !== undefined) {
    system.engineLevel = explicitEngineLevel;
  } else {
    const engineTarget = orbitEngineTarget(state);
    system.engineLevel += (engineTarget - system.engineLevel) * Math.min(1, dt * 3.2);
  }
  system.speedTarget = 1 + 5 * system.engineLevel;
  system.speed += (system.speedTarget - system.speed) * Math.min(1, dt * 3.2);

  const drive = Math.max(
    system.engineLevel,
    state === "speaking" || state === "user-speaking" ? 1 : 0,
    state === "thinking" || state === "connecting" ? 1 : 0,
  );
  const morphTarget = 0.35 + 0.5 * Math.min(1, drive);
  system.morph += (morphTarget - system.morph) * Math.min(1, dt * 5);

  const t = nowMs / 1000;
  for (let k = 0; k < system.os.length; k++) {
    const o = system.os[k]!;
    const dA = o.tw * dt;
    if (dA) {
      const [ax, ay, az] = o.ax;
      const [nx, ny, nz] = o.n;
      const c = Math.cos(dA);
      const s = Math.sin(dA);
      const dot = ax * nx + ay * ny + az * nz;
      const cxp = ay * nz - az * ny;
      const cyp = az * nx - ax * nz;
      const czp = ax * ny - ay * nx;
      const x = nx * c + cxp * s + ax * dot * (1 - c);
      const y2 = ny * c + cyp * s + ay * dot * (1 - c);
      const z = nz * c + czp * s + az * dot * (1 - c);
      const l = Math.hypot(x, y2, z) || 1;
      o.n[0] = x / l;
      o.n[1] = y2 / l;
      o.n[2] = z / l;
    }
    system.radii[k] = o.r0 * (1 + o.brA * Math.sin(t * o.brW + o.brP));
    const ctr = orbitCenterAt(o, t);
    system.centers[k]![0] = ctr[0];
    system.centers[k]![1] = ctr[1];
    system.centers[k]![2] = ctr[2];
  }
  for (let k = 0; k < system.os.length; k++) {
    system.normals[k]![0] = system.os[k]!.n[0];
    system.normals[k]![1] = system.os[k]!.n[1];
    system.normals[k]![2] = system.os[k]!.n[2];
  }
}

export function orbitPlaneBasis(n: Vec3): { u: Vec3; v: Vec3 } {
  const rx = n[2];
  const rz = -n[0];
  const rl = Math.hypot(rx, rz) || 1;
  const ux = rx / rl;
  const uy = 0;
  const uz = rz / rl;
  const vx = n[1] * uz - n[2] * uy;
  const vy = n[2] * ux - n[0] * uz;
  const vz = n[0] * uy - n[1] * ux;
  return { u: [ux, uy, uz], v: [vx, vy, vz] };
}

export function projectOrbitPoint(
  o: OrbitLine,
  a: number,
  rad: number,
  R: number,
  off: Vec3,
  morph: number,
  tSh: number,
  cx: number,
  cy: number,
  u: Vec3,
  v: Vec3,
): { qx: number; qy: number; z: number; s: number; front: boolean } {
  const rr2 = rad * orbitShapeAt(o, a, morph, tSh);
  const ca = Math.cos(a) * rr2;
  const sa = Math.sin(a) * rr2;
  const li = orbitLiftAt(o, a, morph, tSh);
  const ox = off[0] * R;
  const oy = off[1] * R;
  const x = u[0] * ca + v[0] * sa + o.n[0] * li * R + ox;
  const y = u[1] * ca + v[1] * sa + o.n[1] * li * R + oy;
  const z = (u[2] * ca + v[2] * sa) / R + o.n[2] * li + off[2];
  const s = ORBIT_CAMERA_DIST / (ORBIT_CAMERA_DIST - z);
  return { qx: cx + x * s, qy: cy + y * s, z, s, front: z >= 0 };
}

export function hexToRgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16) || 0,
    parseInt(hex.slice(3, 5), 16) || 0,
    parseInt(hex.slice(5, 7), 16) || 0,
  ];
}

export function mixToWhite50([cr, cg, cb]: [number, number, number]): [number, number, number] {
  return [
    Math.round(cr + (255 - cr) * 0.5),
    Math.round(cg + (255 - cg) * 0.5),
    Math.round(cb + (255 - cb) * 0.5),
  ];
}
