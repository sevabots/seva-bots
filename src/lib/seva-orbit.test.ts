import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOrbitSystem,
  FROZEN_ORBIT_TIME,
  ORB_STYLE_KEY,
  ORBIT_SEGMENTS,
  orbitCenterAt,
  orbitLift,
  orbitLiftAt,
  orbitPlaneBasis,
  orbitProfile,
  orbitShapeAt,
  parseOrbStyle,
  projectOrbitPoint,
  readOrbStyle,
  reloadOrbStyle,
  setOrbStyle,
  stepOrbitSystem,
  type Vec3,
} from "./seva-orbit";

function planeAngleDeg(a: Vec3, b: Vec3): number {
  const dot = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
  return (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
}

function maxDiff(a: number[], b: number[]): number {
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - b[i]!));
  return max;
}

afterEach(() => {
  vi.unstubAllGlobals();
  reloadOrbStyle();
});

describe("Seva Orbit maths parity with 7 Live (M16d / M16e)", () => {
  it("matches exact original numbers from agent7/static/live.html for fixed inputs", () => {
    const sys = createOrbitSystem(false);

    expect(sys.os).toHaveLength(7);
    expect(sys.stars).toHaveLength(9);

    // Exact initial plane normals from mulberry32(77) + golden spiral
    expect(sys.normals[0]).toEqual([0.9974457174120672, 0.07142857142857142, 0]);
    expect(sys.normals[3]![0]).toBeCloseTo(0.5269235102573634, 15);
    expect(sys.normals[3]![1]).toBeCloseTo(0.5, 15);
    expect(sys.normals[3]![2]).toBeCloseTo(0.6872784110810248, 15);

    // Exact initial spins and radii
    const expectedSpins = [
      0.13867082729935645,
      -0.08142467244528234,
      0.15633686387911438,
      -0.1175756220612675,
      0.18505692748352887,
      -0.17896390757523478,
      0.145234267776832,
    ];
    const expectedRadii = [
      1.6896327832248061,
      1.6911232118960469,
      1.4231961911078541,
      1.6408360260073094,
      1.4255830887705088,
      1.6183186812791972,
      1.7944927806034685,
    ];
    for (let i = 0; i < 7; i++) {
      expect(sys.spins[i]).toBeCloseTo(expectedSpins[i]!, 15);
      expect(sys.radii[i]).toBeCloseTo(expectedRadii[i]!, 15);
    }

    // Exact sparkle seeds
    expect(sys.stars[0]).toEqual({ orbit: 0, off: 0.8235035908243094, size: 1.023752149590291 });
    expect(sys.stars[8]).toEqual({ orbit: 1, off: 4.498186230140353, size: 1.2755818382836879 });

    // Exact shape, lift and centre wander at fixed inputs
    expect(orbitShapeAt(sys.os[0]!, 1.2, 0.35, 3.7)).toBeCloseTo(1.0158531809369924, 15);
    expect(orbitShapeAt(sys.os[4]!, 2.5, 0.85, 10.0)).toBeCloseTo(1.2000880675358006, 15);
    expect(orbitLiftAt(sys.os[0]!, 1.2, 0.35, 3.7)).toBeCloseTo(0.008466193199966237, 15);
    expect(orbitLiftAt(sys.os[4]!, 2.5, 0.85, 10.0)).toBeCloseTo(-0.129741693014625, 15);

    const c0 = orbitCenterAt(sys.os[0]!, 3.7);
    expect(c0[0]).toBeCloseTo(0.08584054599770113, 15);
    expect(c0[1]).toBeCloseTo(-0.09633505234027814, 15);
    expect(c0[2]).toBeCloseTo(0.04704288000181361, 15);

    const c5 = orbitCenterAt(sys.os[5]!, 10.0);
    expect(c5[0]).toBeCloseTo(-0.04204743199027833, 15);
    expect(c5[1]).toBeCloseTo(0.03995374693879296, 15);
    expect(c5[2]).toBeCloseTo(0.09218574705633859, 15);

    // Exact Rodrigues tumble, breathing, speed and morph after 10 steps (dt=0.05, engineLevel=1)
    for (let i = 1; i <= 10; i++) {
      stepOrbitSystem(sys, 0.05, i * 50, "thinking", false, 1);
    }
    expect(sys.speed).toBeCloseTo(5.125493856170096, 15);
    expect(sys.morph).toBeCloseTo(0.8218432426452636, 15);
    expect(sys.normals[0]![0]).toBeCloseTo(0.9942494401341757, 15);
    expect(sys.normals[0]![1]).toBeCloseTo(0.09395208782574249, 15);
    expect(sys.normals[0]![2]).toBeCloseTo(0.05139120533770336, 15);
    expect(sys.radii[0]).toBeCloseTo(1.7661704813212638, 15);
    expect(sys.centers[0]![0]).toBeCloseTo(0.09662117154913809, 15);
    expect(sys.centers[0]![1]).toBeCloseTo(-0.10174836884167034, 15);
    expect(sys.centers[0]![2]).toBeCloseTo(0.06950435596739866, 15);
  });

  it("keeps distinct planes, breathing, morphing shapes, and bounded screen extent", () => {
    const sys = createOrbitSystem(false);
    const n0 = sys.normals.map((v) => [...v] as Vec3);

    for (let i = 0; i < sys.os.length; i++) {
      for (let j = i + 1; j < sys.os.length; j++) {
        expect(planeAngleDeg(n0[i]!, n0[j]!)).toBeGreaterThan(20);
      }
    }
    expect(sys.spins.some((s) => s > 0) && sys.spins.some((s) => s < 0)).toBe(true);

    const pA = sys.os.map((_, i) => orbitProfile(sys, i, 24, 0.6));
    const lA = sys.os.map((_, i) => orbitLift(sys, i, 24, 0.6));
    for (let i = 0; i < sys.os.length; i++) {
      for (let j = i + 1; j < sys.os.length; j++) {
        expect(maxDiff(pA[i]!, pA[j]!)).toBeGreaterThan(0.03);
      }
    }
    expect(Math.max(...pA.map((p) => Math.max(...p) - Math.min(...p)))).toBeGreaterThan(0.12);
    expect(lA.some((l) => l.some((v) => Math.abs(v) > 0.01))).toBe(true);

    // Step 2s at rest (listening)
    for (let i = 1; i <= 40; i++) stepOrbitSystem(sys, 0.05, 600 + i * 50, "listening", false);
    const n1 = sys.normals.map((v) => [...v] as Vec3);
    expect(Math.max(...n0.map((v, i) => planeAngleDeg(v, n1[i]!)))).toBeGreaterThan(0.2);

    const pB = sys.os.map((_, i) => orbitProfile(sys, i, 24, 2.6));
    for (let i = 0; i < sys.os.length; i++) {
      expect(maxDiff(pA[i]!, pB[i]!)).toBeGreaterThan(0.03);
      expect(sys.radii[i]!).toBeGreaterThanOrEqual(1.1);
      expect(sys.radii[i]!).toBeLessThanOrEqual(1.95);
      for (const v of pB[i]!) expect(v >= 0.65 && v <= 1.35).toBe(true);
      for (const v of orbitLift(sys, i, 24, 2.6)) expect(Math.abs(v)).toBeLessThanOrEqual(0.3);
      const c = sys.centers[i]!;
      expect(Math.hypot(c[0], c[1], c[2])).toBeLessThanOrEqual(0.25);
    }

    // Projection stays within stage extent <= 0.92 and pxRatio >= 1.15
    const size = 220;
    const R = 0.2 * size * 0.45;
    let maxDist = 0;
    let sumDist = 0;
    let countPts = 0;
    for (let k = 0; k < sys.os.length; k++) {
      const o = sys.os[k]!;
      const { u, v } = orbitPlaneBasis(o.n);
      const rad = sys.radii[k]! * R;
      const off = sys.centers[k]!;
      for (let j = 0; j <= ORBIT_SEGMENTS; j++) {
        const pt = projectOrbitPoint(o, (2 * Math.PI * j) / ORBIT_SEGMENTS, rad, R, off, sys.morph, 2.6, size / 2, size / 2, u, v);
        const d = Math.hypot(pt.qx - size / 2, pt.qy - size / 2);
        if (d > maxDist) maxDist = d;
        sumDist += d;
        countPts++;
      }
    }
    expect(maxDist / (size / 2)).toBeLessThanOrEqual(0.92);
    expect(sumDist / countPts / R).toBeGreaterThanOrEqual(1.15);
  });

  it("reacts to thinking, speaking, and listening states", () => {
    const sys = createOrbitSystem(false);
    // Rest (listening)
    for (let i = 1; i <= 20; i++) stepOrbitSystem(sys, 0.05, i * 50, "listening", false);
    expect(sys.speed).toBeLessThan(1.5);
    expect(sys.morph).toBeLessThan(0.5);

    // Thinking speeds up orbits and increases morph
    for (let i = 21; i <= 60; i++) stepOrbitSystem(sys, 0.05, i * 50, "thinking", false);
    expect(sys.speed).toBeGreaterThanOrEqual(4);
    expect(sys.morph).toBeGreaterThanOrEqual(0.7);

    // Listening calms back down
    for (let i = 61; i <= 140; i++) stepOrbitSystem(sys, 0.05, i * 50, "listening", false);
    expect(sys.speed).toBeLessThan(1.5);
    expect(sys.morph).toBeLessThan(0.5);

    // Speaking increases morph
    for (let i = 141; i <= 165; i++) stepOrbitSystem(sys, 0.05, i * 50, "speaking", false);
    expect(sys.morph).toBeGreaterThanOrEqual(0.7);
  });

  it("freezes normals, radii, centres, profile, lift and speed under reduced motion", () => {
    const sys = createOrbitSystem(true);
    const before = JSON.stringify({
      normals: sys.normals,
      radii: sys.radii,
      centers: sys.centers,
      profile: orbitProfile(sys, 0, 12, 0),
      lift: orbitLift(sys, 0, 12, 0),
    });

    for (let i = 1; i <= 30; i++) {
      stepOrbitSystem(sys, 0.05, i * 50, "thinking", true);
    }

    const after = JSON.stringify({
      normals: sys.normals,
      radii: sys.radii,
      centers: sys.centers,
      profile: orbitProfile(sys, 0, 12, 5.5),
      lift: orbitLift(sys, 0, 12, 5.5),
    });
    expect(after).toBe(before);
    expect(sys.speed).toBe(1);
    expect(orbitProfile(sys, 0, 12, 99)).toEqual(orbitProfile(sys, 0, 12, FROZEN_ORBIT_TIME));
  });
});

describe("Orb style persistence", () => {
  it("defaults to Seven's mesh, remembers orbit across reload, and ignores unknown values", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    });

    expect(reloadOrbStyle()).toBe("mesh");
    setOrbStyle("orbit");
    expect(storage.get(ORB_STYLE_KEY)).toBe("orbit");
    expect(reloadOrbStyle()).toBe("orbit");

    storage.set(ORB_STYLE_KEY, "particles");
    expect(readOrbStyle()).toBe("mesh");
    expect(parseOrbStyle("unknown")).toBe("mesh");

    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    });
    expect(readOrbStyle()).toBe("mesh");
  });
});
