import { describe, expect, it } from "vitest";
import { endTurn, mergeCaption, orbitColor, orbParams, type OrbState } from "./seva-orb";

describe("Seva orb", () => {
  it("gives each state a bounded reactive appearance", () => {
    const states: OrbState[] = ["idle", "connecting", "listening", "user-speaking", "thinking", "speaking", "interrupted", "offline", "error"];
    expect(new Set(states.map((state) => orbParams(state, 0, 0).color)).size).toBe(states.length);
    for (const state of states) {
      expect(orbParams(state, 1, 0).radius).toBeGreaterThan(orbParams(state, 0, 0).radius);
      expect(orbParams(state, Infinity, NaN).radius).toBeGreaterThan(0);
      expect(orbParams(state, 20, 0)).toEqual(orbParams(state, 1, 0));
    }
  });

  it("gives Orbit a green look with its own colour for each state", () => {
    const states: OrbState[] = ["idle", "listening", "user-speaking", "thinking", "speaking"];
    expect(new Set(states.map(orbitColor)).size).toBe(states.length);
    for (const state of states) {
      const [r, g, b] = [1, 3, 5].map((at) => parseInt(orbitColor(state).slice(at, at + 2), 16)) as [number, number, number];
      expect(g).toBeGreaterThan(Math.max(r, b));
    }
  });

  it("merges partial multilingual captions and separates completed turns immutably", () => {
    const first = mergeCaption([], "user", "ਸਤਿ ");
    const second = mergeCaption(first, "user", "ਸ੍ਰੀ ਅਕਾਲ");
    expect(first[0]!.text).toBe("ਸਤਿ");
    expect(second[0]!.text).toBe("ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ");
    expect(mergeCaption(endTurn(second), "user", "नमस्ते")).toHaveLength(2);
    expect(mergeCaption(second, "bot", "Hello")).toHaveLength(2);
    expect(mergeCaption(mergeCaption([], "bot", "Hello"), "bot", ", world")[0]!.text).toBe("Hello, world");
  });
});
