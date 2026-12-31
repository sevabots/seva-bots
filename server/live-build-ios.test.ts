import { describe, expect, it } from "vitest";

import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chooseDevice, createIosLive, parseDevices, pruneCompanionState } from "./live-build-ios.ts";

describe("pruneCompanionState", () => {
  const state = JSON.stringify([
    { udid: "A", is_local: true, pid: 111, path: "/tmp/idb/A_companion.sock" },
    { udid: "B", is_local: true, pid: 222, path: "/tmp/idb/B_companion.sock" },
  ]);

  it("drops entries whose companion process is gone", () => {
    const next = pruneCompanionState(state, (pid) => pid === 222, () => true);
    expect(JSON.parse(next!)).toEqual([{ udid: "B", is_local: true, pid: 222, path: "/tmp/idb/B_companion.sock" }]);
  });

  it("leaves the file alone when every companion is alive, or the file is not a list", () => {
    expect(pruneCompanionState(state, () => true, () => true)).toBeNull();
    expect(pruneCompanionState("not json", () => false)).toBeNull();
    expect(pruneCompanionState("{}", () => false)).toBeNull();
  });

  it("drops an entry without a pid when its socket file is gone", () => {
    const orphan = JSON.stringify([{ udid: "A", is_local: true, pid: null, path: "/tmp/idb/A_companion.sock" }]);
    expect(JSON.parse(pruneCompanionState(orphan, () => true, () => false)!)).toEqual([]);
    expect(pruneCompanionState(orphan, () => true, () => true)).toBeNull();
  });
});

describe("without Xcode", () => {
  it("says so plainly and builds nothing", async () => {
    const saved = process.env.DEVELOPER_DIR;
    delete process.env.DEVELOPER_DIR;
    try {
      const ios = createIosLive({ xcodeDeveloper: "/nonexistent/Xcode.app/Contents/Developer" });
      const result = await ios.runner.run({ id: "0123456789ab", root: "/tmp/none", config: { name: "x", kind: "ios", build: "", out: "", ios: { scheme: "App", bundleId: "x.y" } } as never }, "/tmp/none", "abc1234");
      expect(result.state).toBe("unavailable");
      expect(result.message).toMatch(/^Xcode is not installed on this computer/);
    } finally {
      if (saved !== undefined) process.env.DEVELOPER_DIR = saved;
    }
  });

  it("points DEVELOPER_DIR at Xcode and never calls xcode-select", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./live-build-ios.ts", import.meta.url), "utf8");
    expect(source).toContain('env.DEVELOPER_DIR = XCODE_DEVELOPER');
    expect(source).not.toMatch(/["'`]xcode-select["'`]/);
  });
});

// This Mac's real simulator list: 26.5, a 27.0 beta, a finished 27.2, and a beta 27.2 made for one device (iPhone19,4).
const RT = (id: string, version: string, buildversion: string) => ({ identifier: `com.apple.CoreSimulator.SimRuntime.${id}`, version, buildversion, isAvailable: true });
const RUNTIMES = [RT("iOS-26-5", "26.5", "23F77"), RT("iOS-27-0", "27.0", "24A5355p"), RT("iOS-27-2", "27.2", "24B8117"), RT("iOS-27-2-iPhone19-4", "27.2", "24B91016s")];
const dev = (udid: string, name: string, state = "Shutdown") => ({ udid, name, state, isAvailable: true });
const LIST = JSON.stringify({ devices: {
  "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [dev("A265", "iPhone 17 Pro"), dev("A265b", "iPad Pro")],
  "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [dev("B270", "iPhone 17 Pro", "Booted"), dev("B270b", "iPhone 18 Pro")],
  "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [dev("C272", "iPhone 17"), dev("C272b", "iPhone 18 Pro")],
  "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4": [dev("D272", "iPhone 19")],
} });

describe("choosing a simulator", () => {
  const all = parseDevices(LIST, RUNTIMES);
  it("marks beta and device-specific runtimes from the build number and identifier", () => {
    const by = (udid: string) => all.find((device) => device.udid === udid)!;
    expect(by("A265")).toMatchObject({ runtime: "iOS 26.5", beta: false, specific: false });
    expect(by("B270")).toMatchObject({ runtime: "iOS 27.0", build: "24A5355p", beta: true });
    expect(by("C272")).toMatchObject({ runtime: "iOS 27.2", build: "24B8117", beta: false, specific: false });
    expect(by("D272")).toMatchObject({ build: "24B91016s", beta: true, specific: true });
  });
  it("takes the newest finished runtime, even when a beta iPhone is already booted", () => {
    expect(chooseDevice(all)?.udid).toBe("C272");
    expect(chooseDevice(all, "iPhone 17 Pro")?.udid).toBe("A265");
  });
  it("keeps an exact UDID, and falls back to a beta only when nothing else exists", () => {
    expect(chooseDevice(all, "B270")?.udid).toBe("B270");
    expect(chooseDevice(all.filter((device) => device.beta))?.udid).toBe("B270");
    expect(chooseDevice(all.filter((device) => device.udid === "D272"))?.udid).toBe("D272");
    expect(chooseDevice(all.filter((device) => !/iphone/i.test(device.name)))).toBeNull();
  });
});

describe("a launch that never answers", () => {
  it("stops waiting and names the simulator and another one to try", async () => {
    const bin = mkdtempSync(join(tmpdir(), "lb-fake-xcode-"));
    const dev1 = join(bin, "Developer");
    mkdirSync(dev1);
    const script = `#!/bin/sh
if [ "$1" = simctl ]; then
  case "$2" in
    list) if [ "$3" = runtimes ]; then echo '${JSON.stringify({ runtimes: RUNTIMES })}'; else echo '${LIST}'; fi ;;
    launch) exec sleep 30 ;;
    *) exit 0 ;;
  esac
  exit 0
fi
exit 0
`;
    writeFileSync(join(bin, "xcrun"), script);
    writeFileSync(join(bin, "xcodebuild"), `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = -derivedDataPath ] && d="$2"; shift; done
mkdir -p "$d/Build/Products/Debug-iphonesimulator/App.app"
`);
    chmodSync(join(bin, "xcrun"), 0o755);
    chmodSync(join(bin, "xcodebuild"), 0o755);
    const saved = { path: process.env.PATH, dir: process.env.DEVELOPER_DIR };
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.DEVELOPER_DIR = dev1;
    try {
      const ios = createIosLive({ buildsDir: join(bin, "builds"), launchTimeoutMs: 500 });
      const started = Date.now();
      const result = await ios.runner.run({ id: "0123456789ab", root: bin, config: { name: "x", kind: "ios", build: "", out: "", ios: { scheme: "App", bundleId: "x.y" } } as never }, bin, "abc1234");
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(result.state).toBe("failed");
      expect(result.message).toContain("iPhone 17 (iOS 27.2) did not answer");
      expect(result.message).toMatch(/did not answer/);
      expect(result.message).toMatch(/Try iPhone 17 \(iOS 27.2\)|Try iPhone 17 Pro \(iOS 26.5\)/);
    } finally {
      process.env.PATH = saved.path;
      if (saved.dir === undefined) delete process.env.DEVELOPER_DIR; else process.env.DEVELOPER_DIR = saved.dir;
    }
  });
});
