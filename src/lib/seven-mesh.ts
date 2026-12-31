// Seven's "Quantum mesh": the rotating, breathing wire sphere with a bright heart and a drifting starfield, ported from the
// owner's own 7 Live (static/live.html, M16b/M19) at the owner's request. Pure maths and drawing; no React.
import { orbitColor, type OrbState } from "./seva-orb";
import { hexToRgb } from "./seva-orbit";

export const MESH_LATS = 44;
export const MESH_LONS = 88;
const BUCKETS = 8;
const DIST = 3.2;

interface Star { x: number; y: number; z: number; size: number; tw: number; twf: number }
export interface MeshSystem {
  unit: Float32Array; stars: Star[]; random: () => number;
  deform: number; spin: number; rotation: number; level: number; time: number; color: [number, number, number];
}

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function placeStar(star: Star, random: () => number, anyDepth: boolean): Star {
  star.x = random() * 2 - 1; star.y = random() * 2 - 1; star.z = anyDepth ? 0.08 + random() * 0.92 : 1;
  star.size = 0.6 + random() * 1.2; star.tw = random() * Math.PI * 2; star.twf = 1.2 + random() * 2.6;
  return star;
}

export function createMeshSystem(): MeshSystem {
  const unit = new Float32Array(MESH_LATS * MESH_LONS * 3);
  for (let i = 0, at = 0; i < MESH_LATS; i++) {
    const phi = (Math.PI * i) / (MESH_LATS - 1);
    for (let j = 0; j < MESH_LONS; j++) {
      const th = (2 * Math.PI * j) / MESH_LONS;
      unit[at++] = Math.sin(phi) * Math.cos(th); unit[at++] = Math.cos(phi); unit[at++] = Math.sin(phi) * Math.sin(th);
    }
  }
  const random = mulberry32(7);
  const stars = Array.from({ length: 220 }, () => placeStar({ x: 0, y: 0, z: 0, size: 0, tw: 0, twf: 0 }, random, true));
  return { unit, stars, random, deform: 0.06, spin: 0.12, rotation: 0, level: 0, time: 0, color: hexToRgb(orbitColor("listening")) };
}

export function meshTargets(state: OrbState, level: number, reduced: boolean): { deform: number; spin: number } {
  if (reduced) return { deform: 0.06, spin: 0 };
  if (state === "speaking") return { deform: 0.35 + level * 0.18, spin: 0.6 };
  if (state === "thinking" || state === "connecting") return { deform: 0.15 + level * 0.06, spin: 1.2 };
  if (state === "listening" || state === "user-speaking") return { deform: 0.06 + level * 0.04, spin: 0.1 };
  return { deform: 0.06, spin: 0.12 };
}

export function stepMesh(m: MeshSystem, dt: number, state: OrbState, level: number, reduced: boolean): void {
  m.time += reduced ? 0 : dt;
  m.level += (Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0)) - m.level) * Math.min(1, dt * 10);
  const target = meshTargets(state, m.level, reduced);
  const k = Math.min(1, dt * 5);
  m.deform += (target.deform - m.deform) * k;
  m.spin += (target.spin - m.spin) * k;
  m.rotation += reduced ? 0 : m.spin * dt;
  const color = hexToRgb(orbitColor(state));
  const c = reduced ? 1 : Math.min(1, dt * 2.5);
  for (const i of [0, 1, 2] as const) m.color[i] += (color[i] - m.color[i]) * c;
  const warp = reduced ? 0 : 0.035 + m.level * 0.1 + (state === "thinking" ? 0.05 : 0);
  for (const star of m.stars) {
    star.z -= warp * dt;
    if (star.z < 0.06) placeStar(star, m.random, false);
  }
}

/** Every vertex as x, y, depth (0 back, 1 front) for a sphere of radius `radius` centred at cx, cy. */
export function projectMesh(m: MeshSystem, cx: number, cy: number, radius: number): Float32Array {
  const out = new Float32Array(MESH_LATS * MESH_LONS * 3);
  const t = m.time, pitch = 0.35 + 0.05 * Math.sin(t * 0.11);
  const cyw = Math.cos(m.rotation), syw = Math.sin(m.rotation), cpw = Math.cos(pitch), spw = Math.sin(pitch);
  const t1 = t * 0.9, t2 = t * 0.63, t3 = t * 1.31;
  for (let i = 0, at = 0; i < MESH_LATS; i++) {
    const ph = (Math.PI * i) / (MESH_LATS - 1);
    for (let j = 0; j < MESH_LONS; j++, at += 3) {
      const th = (2 * Math.PI * j) / MESH_LONS;
      const r = 1 + m.deform * (0.5 * Math.sin(3 * th + t1) * Math.sin(2 * ph - t2)
        + 0.35 * Math.sin(5 * th - t2) * Math.sin(3 * ph + t3)
        + 0.25 * Math.sin(2 * th + 2 * ph - t3) * Math.cos(2 * ph + t1));
      const x = m.unit[at]! * r, y = m.unit[at + 1]! * r, z = m.unit[at + 2]! * r;
      const x1 = x * cyw + z * syw, z1 = z * cyw - x * syw;
      const y2 = y * cpw - z1 * spw, z2 = y * spw + z1 * cpw;
      const s = DIST / (DIST - z2);
      out[at] = cx + x1 * s * radius; out[at + 1] = cy + y2 * s * radius;
      out[at + 2] = Math.max(0, Math.min(1, (z2 / 1.5 + 1) / 2));
    }
  }
  return out;
}

function radial(ctx: CanvasRenderingContext2D, x: number, y: number, inner: number, outer: number, stops: Array<[number, string]>): void {
  const g = ctx.createRadialGradient(x, y, inner, x, y, outer);
  for (const [at, color] of stops) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, outer, 0, Math.PI * 2); ctx.fill();
}

export function drawMesh(ctx: CanvasRenderingContext2D, m: MeshSystem, w: number, h: number, reduced: boolean): void {
  const cx = w / 2, cy = h * 0.36;
  const [cr, cg, cb] = m.color.map(Math.round) as [number, number, number];
  const tint = (a: number) => `rgba(${cr},${cg},${cb},${a})`;
  ctx.globalCompositeOperation = "source-over";
  const sky = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.75);
  sky.addColorStop(0, "#0a1c1a"); sky.addColorStop(0.55, "#06100f"); sky.addColorStop(1, "#020605");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  ctx.globalCompositeOperation = "lighter";
  const field = Math.max(w, h) * 0.275;
  for (const star of m.stars) {
    const px = cx + (star.x / star.z) * field, py = cy + (star.y / star.z) * field;
    if (px < -4 || px > w + 4 || py < -4 || py > h + 4) continue;
    const near = 1 - star.z;
    const twinkle = reduced ? 1 : 0.625 + 0.375 * Math.sin(m.time * star.twf + star.tw);
    ctx.fillStyle = `rgba(214,255,230,${Math.min(1, (0.18 + 0.75 * near) * twinkle * Math.min(1, near * 6))})`;
    ctx.beginPath(); ctx.arc(px, py, star.size * (0.35 + near * 1.3), 0, Math.PI * 2); ctx.fill();
  }

  const breathe = 0.5 + 0.5 * Math.sin(m.time * 1.4);
  const R = (0.17 + m.level * 0.05 + breathe * 0.01) * Math.min(w, h * 1.15);
  radial(ctx, cx, cy, 0, R * 4.2, [[0, tint(0.2 + m.level * 0.12)], [0.5, tint(0.06)], [1, tint(0)]]);

  const p = projectMesh(m, cx, cy, R);
  const lines = Array.from({ length: BUCKETS }, () => new Path2D()), dots = Array.from({ length: BUCKETS }, () => new Path2D());
  const bucket = (depth: number) => Math.min(BUCKETS - 1, Math.floor(depth * BUCKETS));
  const link = (a: number, b: number) => {
    const k = bucket((p[a + 2]! + p[b + 2]!) / 2);
    lines[k]!.moveTo(p[a]!, p[a + 1]!); lines[k]!.lineTo(p[b]!, p[b + 1]!);
  };
  for (let i = 0; i < MESH_LATS; i++) for (let j = 0; j < MESH_LONS; j++) {
    const a = (i * MESH_LONS + j) * 3;
    if (i < MESH_LATS - 1) link(a, a + MESH_LONS * 3);
    if (i < 2 || i >= MESH_LATS - 2) continue; // no rings collapsing onto the poles
    link(a, (i * MESH_LONS + ((j + 1) % MESH_LONS)) * 3);
    const k = bucket(p[a + 2]!), size = 0.4 + p[a + 2]! * 0.7;
    dots[k]!.moveTo(p[a]! + size, p[a + 1]!); dots[k]!.arc(p[a]!, p[a + 1]!, size, 0, Math.PI * 2);
  }
  ctx.lineCap = "round";
  ctx.lineWidth = 0.7;
  const strength = 0.75 + m.level * 0.35;
  for (let k = 0; k < BUCKETS; k++) {
    const d = k / (BUCKETS - 1), a = Math.min(1, (0.08 + 0.6 * d * d) * strength), white = d * d * 0.4;
    const mix = [cr, cg, cb].map((v) => Math.round(v + (255 - v) * white)).join(",");
    ctx.strokeStyle = `rgba(${mix},${a})`; ctx.stroke(lines[k]!);
    ctx.fillStyle = `rgba(${mix},${Math.min(1, a * 1.5)})`; ctx.fill(dots[k]!);
  }

  const core = R * (0.42 + breathe * 0.05 + m.level * 0.1);
  radial(ctx, cx, cy, core * 0.1, core * 2.6, [[0, tint(0.4)], [0.5, tint(0.12)], [1, tint(0)]]);
  radial(ctx, cx, cy, 0, core, [[0, "rgba(255,255,255,0.96)"], [0.4, "rgba(235,255,243,0.7)"], [0.75, tint(0.35)], [1, tint(0)]]);
  ctx.globalCompositeOperation = "source-over";
}
