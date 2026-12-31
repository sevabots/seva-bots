// The iPhone target of Live Build: builds a snapshot with xcodebuild for one chosen simulator, installs and launches it
// with simctl, streams that simulator's screen (idb video-stream, MJPEG) and sends taps, swipes and text to the same
// UDID through idb. Input is limited to the device surface; nothing reaches the Mac outside the simulator.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, rm } from "node:fs/promises";

import type { LiveBuildIos } from "../shared/live-build.ts";
import type { IosRunner, LiveBuildConfig } from "./live-build.ts";

const XCODE_DEVELOPER = "/Applications/Xcode.app/Contents/Developer";
const IDB = join(homedir(), ".local/share/idb-venv/bin/idb");
const COMPANION = "/opt/homebrew/bin/idb_companion";
const BUILD_TIMEOUT_MS = 10 * 60_000;
const LAUNCH_TIMEOUT_MS = 45_000;
/** idb's record of running companions; an entry whose process died makes every idb call fail until it is removed. */
const IDB_STATE = "/tmp/idb/state";

/** `beta`: a runtime whose build number ends in a letter after its digits (24A5355p), Apple's mark for a seed or internal build; a
 * released one is digits, a capital letter, digits (24B8117). `specific`: a runtime made for one kind of device, its identifier carries more than iOS-<major>-<minor>. */
export interface Device { udid: string; name: string; runtime: string; state: string; build?: string; beta?: boolean; specific?: boolean }
export interface Runtime { identifier: string; version: string; buildversion: string; isAvailable?: boolean }
export interface Screen { widthPoints: number; heightPoints: number }

interface Session {
  device: Device;
  scheme: string;
  bundleId: string;
  state: LiveBuildIos;
  screen: Screen | null;
  stream: ChildProcess | null;
  frame: Buffer | null;
  frameAt: number;
  wanted: boolean;
}

function developerEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (!env.DEVELOPER_DIR && existsSync(XCODE_DEVELOPER)) env.DEVELOPER_DIR = XCODE_DEVELOPER;
  return env;
}

function run(file: string, args: string[], options: { cwd?: string; timeoutMs?: number } = {}): Promise<{ ok: boolean; out: string; timedOut?: boolean }> {
  return new Promise((done) => {
    execFile(file, args, { cwd: options.cwd, env: developerEnv(), timeout: options.timeoutMs ?? 120_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => done({ ok: !error, out: `${stdout}${stderr}`, ...(error && (error.killed || (error as { signal?: string }).signal) ? { timedOut: true } : {}) }));
  });
}

/** Drops companion entries whose process or socket is gone; returns the new file text, or null when nothing changed. */
export function pruneCompanionState(text: string, alive: (pid: number) => boolean, socketExists: (path: string) => boolean = existsSync): string | null {
  let entries: unknown;
  try { entries = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(entries)) return null;
  const kept = entries.filter((entry) => {
    const { pid, path } = (entry ?? {}) as { pid?: unknown; path?: unknown };
    if (typeof path === "string" && !socketExists(path)) return false;
    return typeof pid !== "number" || alive(pid);
  });
  return kept.length === entries.length ? null : JSON.stringify(kept);
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

function pruneDeadCompanions(log: (line: string) => void) {
  try {
    const next = pruneCompanionState(readFileSync(IDB_STATE, "utf8"), processAlive);
    if (next === null) return;
    writeFileSync(IDB_STATE, next);
    log("removed a stale idb companion entry");
  } catch { /* no state file yet */ }
}

const rank = (device: Device) => (device.beta || device.specific ? 1 : 0);
const newest = (a: Device, b: Device) => b.runtime.localeCompare(a.runtime, undefined, { numeric: true }) || (b.build ?? "").localeCompare(a.build ?? "", undefined, { numeric: true });

/** An iPhone on a finished, general runtime wins over one on a beta or device-specific runtime, which is used only when nothing else
 * exists. Within a tier: the named device (a UDID exactly), a booted one, then the newest runtime. */
export function chooseDevice(devices: readonly Device[], wanted?: string): Device | null {
  const phones = devices.filter((device) => /iphone/i.test(device.name));
  const byUdid = wanted ? phones.find((device) => device.udid === wanted) : undefined;
  if (byUdid) return byUdid;
  const pool = wanted && phones.some((device) => device.name === wanted) ? phones.filter((device) => device.name === wanted) : phones;
  return [...pool].sort((a, b) => rank(a) - rank(b) || Number(b.state === "Booted") - Number(a.state === "Booted") || newest(a, b))[0] ?? null;
}

export function parseDevices(json: string, runtimes: readonly Runtime[] = []): Device[] {
  const parsed = JSON.parse(json) as { devices: Record<string, Array<{ udid: string; name: string; state: string; isAvailable?: boolean }>> };
  return Object.entries(parsed.devices).flatMap(([identifier, list]) => {
    const info = runtimes.find((runtime) => runtime.identifier === identifier);
    const short = identifier.replace("com.apple.CoreSimulator.SimRuntime.", "");
    const runtime = info ? `iOS ${info.version}` : short.replace(/^iOS-(\d+)-(\d+)$/, "iOS $1.$2");
    const build = info?.buildversion;
    return list.filter((device) => device.isAvailable !== false).map((device) => ({
      udid: device.udid, name: device.name, state: device.state, runtime,
      ...(build ? { build, beta: /\d[a-z]$/.test(build) } : {}),
      specific: !/^iOS-\d+-\d+$/.test(short),
    }));
  });
}

/** Pulls whole JPEGs out of an MJPEG byte stream. Returns the newest complete frame and the unread rest. */
export function splitJpegs(buffer: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let start = buffer.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
  while (start !== -1) {
    const end = buffer.indexOf(Buffer.from([0xff, 0xd9]), start + 3);
    if (end === -1) break;
    frames.push(buffer.subarray(start, end + 2));
    start = buffer.indexOf(Buffer.from([0xff, 0xd8, 0xff]), end + 2);
  }
  const rest = start === -1 ? Buffer.alloc(0) : buffer.subarray(start);
  return { frames, rest: rest.length > 8 * 1024 * 1024 ? Buffer.alloc(0) : rest };
}

export type IosInput =
  | { type: "tap"; x: number; y: number }
  | { type: "swipe"; x: number; y: number; x2: number; y2: number }
  | { type: "text"; text: string };

/** Normalised (0..1 of the device surface) input to device points; anything off the surface is refused. */
export function toDeviceInput(raw: Record<string, unknown>, screen: Screen): { ok: true; args: string[] } | { ok: false; error: string } {
  const unit = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null);
  const px = (value: number) => String(Math.round(value * screen.widthPoints));
  const py = (value: number) => String(Math.round(value * screen.heightPoints));
  if (raw.type === "tap") {
    const x = unit(raw.x), y = unit(raw.y);
    if (x === null || y === null) return { ok: false, error: "That point is outside the phone screen." };
    return { ok: true, args: ["ui", "tap", px(x), py(y)] };
  }
  if (raw.type === "swipe") {
    const x = unit(raw.x), y = unit(raw.y), x2 = unit(raw.x2), y2 = unit(raw.y2);
    if (x === null || y === null || x2 === null || y2 === null) return { ok: false, error: "That swipe leaves the phone screen." };
    return { ok: true, args: ["ui", "swipe", px(x), py(y), px(x2), py(y2), "--duration", "0.25"] };
  }
  if (raw.type === "text" && typeof raw.text === "string" && raw.text.length > 0 && raw.text.length <= 500) {
    return { ok: true, args: ["ui", "text", raw.text] };
  }
  return { ok: false, error: "Send a tap, a swipe or some text." };
}

export function createIosLive(options: { log?(line: string): void; buildsDir?: string; xcodeDeveloper?: string; launchTimeoutMs?: number } = {}) {
  const sessions = new Map<string, Session>();
  const log = (line: string) => options.log?.(`live build ios: ${line}`);

  async function devices(): Promise<Device[]> {
    const listed = await run("xcrun", ["simctl", "list", "devices", "available", "-j"]);
    if (!listed.ok) throw new Error(`simctl could not list simulators: ${listed.out.trim().slice(0, 300)}`);
    const known = await run("xcrun", ["simctl", "list", "runtimes", "-j"]);
    let runtimes: Runtime[] = [];
    try { if (known.ok) runtimes = (JSON.parse(known.out) as { runtimes: Runtime[] }).runtimes; } catch { /* the device list alone still works */ }
    return parseDevices(listed.out, runtimes);
  }

  function idb(args: string[], udid: string, timeoutMs = 30_000) {
    pruneDeadCompanions(log);
    return run(IDB, ["--companion-path", COMPANION, ...args, "--udid", udid], { timeoutMs });
  }

  async function readScreen(session: Session) {
    if (session.screen) return;
    const described = await idb(["describe", "--json"], session.device.udid);
    try {
      const dims = (JSON.parse(described.out.slice(described.out.indexOf("{"))) as { screen_dimensions?: { width_points?: number; height_points?: number } }).screen_dimensions;
      if (dims?.width_points && dims.height_points) session.screen = { widthPoints: dims.width_points, heightPoints: dims.height_points };
    } catch { /* input stays unavailable */ }
  }

  function inputAvailable(): { input: LiveBuildIos["input"]; inputReason?: string } {
    if (!existsSync(IDB)) return { input: "unavailable", inputReason: `idb is not installed (${IDB})` };
    if (!existsSync(COMPANION)) return { input: "unavailable", inputReason: `idb_companion is not installed (${COMPANION})` };
    return { input: "available" };
  }

  function startStream(id: string, session: Session) {
    if (session.stream || !existsSync(IDB)) return;
    pruneDeadCompanions(log);
    const child = spawn(IDB, ["--companion-path", COMPANION, "video-stream", "--udid", session.device.udid, "--format", "mjpeg", "--fps", "10", "--scale-factor", "0.5", "--compression-quality", "0.6"], { env: developerEnv(), windowsHide: true });
    session.stream = child;
    let pending: Buffer = Buffer.alloc(0);
    child.stdout.on("data", (chunk: Buffer) => {
      const { frames, rest } = splitJpegs(Buffer.concat([pending, chunk]));
      pending = rest;
      if (frames.length) { session.frame = Buffer.from(frames.at(-1)!); session.frameAt = Date.now(); }
    });
    child.on("close", () => {
      session.stream = null;
      // Reconnect after a transient drop while the project still wants the phone.
      if (session.wanted && sessions.get(id) === session) setTimeout(() => startStream(id, session), 1_500).unref?.();
    });
  }

  function stopSession(session: Session) {
    session.wanted = false;
    session.stream?.kill("SIGTERM");
    session.stream = null;
  }

  const runner: IosRunner = {
    async run(project: { id: string; root: string; config: LiveBuildConfig }, snapshotDir: string, revision: string): Promise<LiveBuildIos> {
      const cfg = project.config.ios;
      const base = (state: Partial<LiveBuildIos>, device?: Device): LiveBuildIos => ({
        udid: device?.udid ?? "", deviceName: device?.name ?? "", runtime: device?.runtime ?? "", scheme: cfg?.scheme ?? "", bundleId: cfg?.bundleId ?? "",
        state: "failed", revision, message: "", ...inputAvailable(), ...state,
      });
      if (!cfg?.scheme || !cfg.bundleId) return base({ state: "unavailable", message: "livebuild.json needs ios.scheme and ios.bundleId" });
      const developer = process.env.DEVELOPER_DIR ?? options.xcodeDeveloper ?? XCODE_DEVELOPER;
      if (!existsSync(developer)) return base({ state: "unavailable", message: `Xcode is not installed on this computer (looked in ${developer}), so the iPhone app cannot run here. Install Xcode to see it in the simulator.` });
      let list: Device[];
      try { list = await devices(); } catch (error) { return base({ state: "unavailable", message: error instanceof Error ? error.message : String(error) }); }
      const old = sessions.get(project.id);
      // A simulator already chosen for this project stays chosen while it exists.
      const device = (old && list.find((one) => one.udid === old.device.udid)) || chooseDevice(list, cfg.simulator);
      if (!device) return base({ state: "unavailable", message: "No iPhone simulator is installed. Add one in Xcode, in its Settings under Components." });
      if (old && old.device.udid !== device.udid) stopSession(old);
      const session: Session = old && old.device.udid === device.udid ? old : {
        device, scheme: cfg.scheme, bundleId: cfg.bundleId, state: base({ state: "building" }, device), screen: null, stream: null, frame: null, frameAt: 0, wanted: true,
      };
      session.wanted = true;
      sessions.set(project.id, session);
      const set = (patch: Partial<LiveBuildIos>) => { session.state = { ...session.state, ...patch, revision }; return session.state; };
      set({ state: "building", message: `xcodebuild ${cfg.scheme} for ${device.name} (${device.runtime})` });
      const derived = join(options.buildsDir ?? tmpdir(), `ios-${project.id}`);
      mkdirSync(derived, { recursive: true });
      const container = cfg.workspace ? ["-workspace", cfg.workspace] : cfg.project ? ["-project", cfg.project] : [];
      const built = await run("xcodebuild", [...container, "-scheme", cfg.scheme, "-configuration", "Debug", "-destination", `id=${device.udid}`, "-derivedDataPath", derived, "CODE_SIGNING_ALLOWED=NO", "build"], { cwd: snapshotDir, timeoutMs: BUILD_TIMEOUT_MS });
      if (!built.ok) {
        const line = built.out.split("\n").find((one) => /error:/.test(one)) ?? built.out.trim().split("\n").at(-1) ?? "xcodebuild failed";
        return set({ state: "failed", message: `xcodebuild failed: ${line.trim().slice(0, 400)}` });
      }
      const products = join(derived, "Build", "Products", "Debug-iphonesimulator");
      const app = existsSync(products) ? readdirSync(products).find((name) => name.endsWith(".app")) : undefined;
      if (!app) return set({ state: "failed", message: `xcodebuild made no .app in ${products}` });
      set({ state: "installing", message: `installing ${app} on ${device.name}` });
      if (device.state !== "Booted") await run("xcrun", ["simctl", "boot", device.udid]);
      const booted = await run("xcrun", ["simctl", "bootstatus", device.udid, "-b"], { timeoutMs: 180_000 });
      if (!booted.ok) return set({ state: "failed", message: `the simulator did not boot: ${booted.out.trim().slice(-300)}` });
      session.device = { ...device, state: "Booted" };
      const installed = await run("xcrun", ["simctl", "install", device.udid, join(products, app)]);
      if (!installed.ok) return set({ state: "failed", message: `simctl install failed: ${installed.out.trim().slice(-300)}` });
      await run("xcrun", ["simctl", "terminate", device.udid, cfg.bundleId]);
      const launched = await run("xcrun", ["simctl", "launch", device.udid, cfg.bundleId], { timeoutMs: options.launchTimeoutMs ?? LAUNCH_TIMEOUT_MS });
      if (launched.timedOut) {
        const other = list.find((one) => one.udid !== device.udid && /iphone/i.test(one.name) && !one.beta && !one.specific);
        return set({ state: "failed", message: `${device.name} (${device.runtime}${device.beta ? ", beta" : ""}) did not answer when launching the app in time (waited ${Math.max(1, Math.round((options.launchTimeoutMs ?? LAUNCH_TIMEOUT_MS) / 1000))} s).${other ? ` Try ${other.name} (${other.runtime}): set "simulator" in livebuild.json to ${other.udid}.` : " Add another iPhone simulator in Xcode, in its Settings under Components."}` });
      }
      if (!launched.ok) return set({ state: "failed", message: `simctl launch failed: ${launched.out.trim().slice(-300)}` });
      for (let attempt = 0; attempt < 3 && !session.screen; attempt++) {
        if (attempt) await new Promise((done) => setTimeout(done, 2_000));
        await readScreen(session);
      }
      startStream(project.id, session);
      log(`${cfg.bundleId} ${revision} running on ${device.name} (${device.runtime})`);
      return set({ state: "running", message: `${cfg.bundleId} on ${device.name} · ${device.runtime}`, ...(session.screen ? { inputReason: undefined, ...inputAvailable() } : { input: "unavailable" as const, inputReason: "idb could not read the screen size" }) });
    },
    status(projectId: string): LiveBuildIos | null {
      return sessions.get(projectId)?.state ?? null;
    },
    stop(projectId: string) {
      const session = sessions.get(projectId);
      if (session) stopSession(session);
      sessions.delete(projectId);
    },
  };

  return {
    runner,
    /** The newest frame from the live stream; a one-off simctl screenshot while the stream starts. */
    async frame(projectId: string): Promise<Buffer | null> {
      const session = sessions.get(projectId);
      if (!session) return null;
      if (session.frame && Date.now() - session.frameAt < 5_000) return session.frame;
      const file = join(tmpdir(), `lb-sim-${projectId}.jpg`);
      const shot = await run("xcrun", ["simctl", "io", session.device.udid, "screenshot", "--type=jpeg", file], { timeoutMs: 20_000 });
      if (!shot.ok) return session.frame;
      const data = await readFile(file).catch(() => null);
      await rm(file, { force: true });
      return data ?? session.frame;
    },
    async input(projectId: string, raw: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
      const session = sessions.get(projectId);
      if (!session || session.state.state !== "running") return { ok: false, error: "The phone app is not running." };
      if (!session.screen) {
        // The first read can fail (a stale companion, idb still starting); try again before refusing.
        await readScreen(session);
        if (session.screen) session.state = { ...session.state, inputReason: undefined, ...inputAvailable() };
        startStream(projectId, session);
      }
      if (session.state.input !== "available" || !session.screen) return { ok: false, error: session.state.inputReason ?? "Input is not available for this simulator." };
      const parsed = toDeviceInput(raw, session.screen);
      if (!parsed.ok) return parsed;
      const result = await idb(parsed.args, session.device.udid);
      return result.ok ? { ok: true } : { ok: false, error: result.out.trim().slice(-300) || "idb did not accept the input" };
    },
    stopAll() {
      for (const session of sessions.values()) stopSession(session);
      sessions.clear();
    },
  };
}

export type IosLive = ReturnType<typeof createIosLive>;
