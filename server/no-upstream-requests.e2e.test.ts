// A fresh Seva Bots server, with default settings, must not contact the upstream project's hosts (openmausbot.com,
// mausbot.com and their relatives). A preload records every host the server asks for, through fetch, http(s), net, tls
// and dns, and the test fails if one of them is an upstream host.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const UPSTREAM = /(^|\.)(openmausbot\.com|mausbot\.com|mausbot\.cloud|mausbot\.si|[a-z0-9-]+\.fly\.dev|workers\.dev)$/i;
/** Any address whose path or query names the upstream project, on any host (GitHub, raw.githubusercontent.com, a CDN). */
const UPSTREAM_PATH = /milind-soni|openmausbot|mausbot/i;

let home = "", seen = "", child: ChildProcess | undefined, log = "";

const PRELOAD = (file: string) => `
import fs from "node:fs"; import http from "node:http"; import https from "node:https"; import net from "node:net"; import tls from "node:tls"; import dns from "node:dns";
const note = (kind, host) => { try { fs.appendFileSync(${JSON.stringify(file)}, kind + " " + String(host) + "\\n"); } catch {} };
note("armed", "yes");
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => { try { note("fetch", new URL(typeof input === "string" ? input : input.url ?? String(input)).href); } catch {} return realFetch(input, init); };
for (const mod of [http, https]) for (const name of ["request", "get"]) {
  const real = mod[name];
  mod[name] = (...args) => { try { const a = args[0]; note(name, typeof a === "string" || a instanceof URL ? new URL(String(a)).href : (a?.protocol ?? "https:") + "//" + (a?.hostname ?? a?.host ?? "") + (a?.path ?? "/")); } catch {} return real.apply(mod, args); };
}
const realConnect = net.connect; net.connect = (...args) => { const a = args[0]; note("net", typeof a === "object" ? a.host ?? "" : args[1] ?? ""); return realConnect.apply(net, args); };
const realTls = tls.connect; tls.connect = (...args) => { const a = args[0]; note("tls", typeof a === "object" ? a.servername ?? a.host ?? "" : args[1] ?? ""); return realTls.apply(tls, args); };
const realLookup = dns.lookup; dns.lookup = (host, ...rest) => { note("dns", host); return realLookup.call(dns, host, ...rest); };
`;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "omb-no-upstream-"));
  seen = join(home, "hosts.log");
  const dataDir = join(home, ".sevabots");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(home, "tmp"), { recursive: true });
  const preload = join(home, "preload.mjs");
  writeFileSync(preload, PRELOAD(seen));
  const port = await freePortBlock([0, 1]);
  child = spawn(process.execPath, ["--import", preload, join(SERVER_DIR, "index.ts")], {
    cwd: resolve(SERVER_DIR, ".."),
    // Default settings: no Cloud role, no report address, no broker, no staging switch.
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: join(home, "tmp"), OMB_DATA_DIR: dataDir, OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => { log += chunk; });
  child.stderr?.on("data", (chunk) => { log += chunk; });
  const deadline = Date.now() + 25_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the server exited:\n${log}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error(`the server did not start:\n${log}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  // Launch-time and timer-driven work (clock check, report sender, licence, update and connected-app checks) gets a few seconds.
  await new Promise((resolveWait) => setTimeout(resolveWait, 6_000));
}, 60_000);

afterAll(async () => {
  if (child) await waitForExit(child, { signal: "SIGTERM" });
  if (home) removeTempDir(home);
});

it("makes no request to an upstream host with default settings", () => {
  expect(existsSync(seen), "the recording preload did not run").toBe(true);
  const lines = readFileSync(seen, "utf8").split("\n").filter(Boolean);
  expect(lines, "the recording preload did not arm").toContain("armed yes");
  const addresses = lines.map((line) => line.split(" ").slice(1).join(" ").trim());
  const hostOf = (address: string) => { try { return new URL(address).hostname; } catch { return address; } };
  const upstream = addresses.filter((address) => UPSTREAM.test(hostOf(address)));
  expect(upstream).toEqual([]);
  // Whole addresses, not host names: github.com and raw.githubusercontent.com are fine hosts, the upstream repository on them is not.
  const upstreamPath = addresses.filter((address) => UPSTREAM_PATH.test(address));
  expect(upstreamPath).toEqual([]);
  // For the record: OMB_OUTSIDE_URLS_FILE=path writes every address a default start asked for.
  if (process.env.OMB_OUTSIDE_URLS_FILE) writeFileSync(process.env.OMB_OUTSIDE_URLS_FILE, [...new Set(addresses)].sort().join("\n") + "\n");
});
