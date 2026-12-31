import { describe, expect, it } from "vitest";
import { createMeshSystem, MESH_LATS, MESH_LONS, meshTargets, projectMesh, stepMesh } from "./seven-mesh";

describe("Seven's mesh", () => {
  it("projects a full sphere around its centre, in the same place every time", () => {
    const a = projectMesh(createMeshSystem(), 300, 200, 100), b = projectMesh(createMeshSystem(), 300, 200, 100);
    expect(a).toEqual(b);
    expect(a).toHaveLength(MESH_LATS * MESH_LONS * 3);
    for (let i = 0; i < a.length; i += 3) {
      expect(Math.hypot(a[i]! - 300, a[i + 1]! - 200)).toBeLessThan(170);
      expect(a[i + 2]!).toBeGreaterThanOrEqual(0);
      expect(a[i + 2]!).toBeLessThanOrEqual(1);
    }
  });

  it("ripples more while speaking and turns faster while thinking", () => {
    expect(meshTargets("speaking", 0, false).deform).toBeGreaterThan(meshTargets("listening", 1, false).deform);
    expect(meshTargets("thinking", 0, false).spin).toBeGreaterThan(meshTargets("speaking", 1, false).spin);
  });

  it("keeps still when less motion is asked for, and keeps every star in front of the viewer", () => {
    const still = createMeshSystem(), before = still.stars.map((s) => s.z);
    for (let i = 0; i < 50; i++) stepMesh(still, 0.05, "speaking", 1, true);
    expect([still.rotation, still.time]).toEqual([0, 0]);
    expect(still.stars.map((s) => s.z)).toEqual(before);
    const live = createMeshSystem();
    for (let i = 0; i < 2000; i++) stepMesh(live, 0.05, "speaking", Number.NaN, false);
    expect(live.stars.every((s) => s.z > 0.05)).toBe(true);
    expect(live.rotation).toBeGreaterThan(1);
  });
});
