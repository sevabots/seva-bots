import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { harnessMcpRequest } from "../harness-mcp-request.ts";
import { SERVER_ROOT } from "../proxy-paths.ts";
import {
  createSkydiveHost,
  defaultSkydiveScriptPath,
  resolveSkydiveOwnerRequest,
  SKYDIVE_OWNER_REQUEST_META,
} from "./host.ts";
import { OUTSIDE, OUTSIDE_EVENT, type WorkOrigin } from "../peer-provenance.ts";

describe("defaultSkydiveScriptPath", () => {
  it("honors explicit OMB_SKYDIVE_SCRIPT override first", () => {
    const resolved = defaultSkydiveScriptPath(
      { OMB_SKYDIVE_SCRIPT: "/custom/skydive_mcp.py", OMB_RESOURCES_PATH: "/App/Contents/Resources" },
      { serverRoot: "/App/Contents/Resources/server", exists: () => true },
    );
    expect(resolved).toBe("/custom/skydive_mcp.py");
  });

  it("resolves packaged Electron Resources/skydive/skydive_mcp.py via OMB_RESOURCES_PATH", () => {
    const expected = join("/App/Contents/Resources", "skydive", "skydive_mcp.py");
    const resolved = defaultSkydiveScriptPath(
      { OMB_RESOURCES_PATH: "/App/Contents/Resources" },
      { serverRoot: "/App/Contents/Resources/server", exists: (p) => p === expected },
    );
    expect(resolved).toBe(expected);
  });

  it("resolves standalone packaged dist-server/skydive/skydive_mcp.py bundle", () => {
    const expected = join("/opt/sevabots/dist-server", "skydive", "skydive_mcp.py");
    const resolved = defaultSkydiveScriptPath(
      {},
      { serverRoot: "/opt/sevabots/dist-server", exists: (p) => p === expected },
    );
    expect(resolved).toBe(expected);
  });

  it("resolves dev repo checkout (<repo>/server -> <repo>/skydive/skydive_mcp.py)", () => {
    const expected = join("/repo/server", "..", "skydive", "skydive_mcp.py");
    const resolved = defaultSkydiveScriptPath(
      {},
      { serverRoot: "/repo/server", exists: (p) => p === expected },
    );
    expect(resolved).toBe(expected);
    // Also resolves the real repo skydive_mcp.py from current SERVER_ROOT
    expect(defaultSkydiveScriptPath({})).toBe(join(SERVER_ROOT, "..", "skydive", "skydive_mcp.py"));
  });

  it("is wired into electron-builder.yml extraResources and scripts/bundle-server.mjs", () => {
    const builderYml = readFileSync(join(SERVER_ROOT, "..", "electron-builder.yml"), "utf8");
    expect(builderYml).toMatch(/from:\s*skydive\b/);
    expect(builderYml).toMatch(/to:\s*skydive\b/);
    const bundleScript = readFileSync(join(SERVER_ROOT, "..", "scripts", "bundle-server.mjs"), "utf8");
    expect(bundleScript).toContain("skydive_mcp.py");
  });
});

const USER_ORIGIN: WorkOrigin = { kind: "user", request: "Send the email" };

describe("resolveSkydiveOwnerRequest", () => {
  const ownerMessage = {
    id: "m1",
    role: "user",
    kind: "text",
    text: "Please click Send on the draft",
  };
  const baseDirect = {
    generation: "gen-1",
    generations: new Set(["gen-1"]),
    messageId: "m1",
    origin: USER_ORIGIN,
    personLine: true as const,
    kind: "person" as const,
  };
  const baseCap = { threadId: "t1", generation: "gen-1", depth: 0 };

  it("returns the owner's actual message text for a verified direct owner turn", () => {
    expect(resolveSkydiveOwnerRequest({
      capability: baseCap,
      origin: USER_ORIGIN,
      directRequest: baseDirect,
      findMessage: (id) => (id === "m1" ? ownerMessage : undefined),
    })).toBe("Please click Send on the draft");
  });

  it("returns the owner's message text for a verified direct room turn", () => {
    expect(resolveSkydiveOwnerRequest({
      capability: baseCap,
      origin: USER_ORIGIN,
      roomRequestMessageId: "m1",
      findMessage: (id) => (id === "m1" ? ownerMessage : undefined),
    })).toBe("Please click Send on the draft");
  });

  it("returns empty string for bot handoffs even when origin was handed on from a user", () => {
    expect(resolveSkydiveOwnerRequest({
      capability: { ...baseCap, depth: 1 },
      origin: USER_ORIGIN,
      directRequest: { ...baseDirect, personLine: undefined, kind: "handoff" },
      findMessage: () => ownerMessage,
    })).toBe("");
    expect(resolveSkydiveOwnerRequest({
      capability: { ...baseCap, roomHandoffId: "node-2" },
      origin: USER_ORIGIN,
      roomRequestMessageId: "m1",
      findMessage: () => ownerMessage,
    })).toBe("");
    expect(resolveSkydiveOwnerRequest({
      capability: baseCap,
      origin: USER_ORIGIN,
      directRequest: { ...baseDirect, kind: "handoff" },
      findMessage: () => ownerMessage,
    })).toBe("");
  });

  it("returns empty string for routines, webhooks, relayed messages, API, guest, and stopped turns", () => {
    // Routine
    expect(resolveSkydiveOwnerRequest({
      capability: baseCap,
      origin: OUTSIDE,
      directRequest: { ...baseDirect, origin: OUTSIDE, personLine: undefined, automation: "schedule", kind: "routine" },
      findMessage: () => ownerMessage,
    })).toBe("");
    // Webhook
    expect(resolveSkydiveOwnerRequest({
      capability: baseCap,
      origin: OUTSIDE_EVENT,
      directRequest: { ...baseDirect, origin: OUTSIDE_EVENT, personLine: undefined, automation: "webhook", kind: "webhook" },
      findMessage: () => ownerMessage,
    })).toBe("");
    // Relayed message (even if directRequest looked like a person line)
    expect(resolveSkydiveOwnerRequest({
      capability: baseCap,
      origin: USER_ORIGIN,
      directRequest: baseDirect,
      findMessage: () => ({ ...ownerMessage, relayed: true }),
    })).toBe("");
    // Peer ask / automated / API / aside messages
    for (const override of [{ peerAsk: true }, { automated: true }, { via: "api" }, { aside: true }]) {
      expect(resolveSkydiveOwnerRequest({
        capability: baseCap,
        origin: USER_ORIGIN,
        directRequest: baseDirect,
        findMessage: () => ({ ...ownerMessage, ...override }),
      })).toBe("");
    }
    // Guest / confined / apiFenced / linkLimited / externalRuntime / stopped / wrong generation
    expect(resolveSkydiveOwnerRequest({ capability: baseCap, origin: USER_ORIGIN, directRequest: baseDirect, guestDriven: true, findMessage: () => ownerMessage })).toBe("");
    expect(resolveSkydiveOwnerRequest({ capability: baseCap, origin: USER_ORIGIN, directRequest: baseDirect, confined: true, findMessage: () => ownerMessage })).toBe("");
    expect(resolveSkydiveOwnerRequest({ capability: baseCap, origin: USER_ORIGIN, directRequest: baseDirect, apiFenced: true, findMessage: () => ownerMessage })).toBe("");
    expect(resolveSkydiveOwnerRequest({ capability: baseCap, origin: USER_ORIGIN, directRequest: baseDirect, linkLimited: true, findMessage: () => ownerMessage })).toBe("");
    expect(resolveSkydiveOwnerRequest({ capability: { ...baseCap, externalRuntime: { id: "ext" } }, origin: USER_ORIGIN, directRequest: baseDirect, findMessage: () => ownerMessage })).toBe("");
    expect(resolveSkydiveOwnerRequest({ capability: baseCap, origin: USER_ORIGIN, directRequest: { ...baseDirect, stopped: true }, findMessage: () => ownerMessage })).toBe("");
    expect(resolveSkydiveOwnerRequest({ capability: { ...baseCap, generation: "gen-other" }, origin: USER_ORIGIN, directRequest: baseDirect, findMessage: () => ownerMessage })).toBe("");
  });
});

describe("createSkydiveHost with real skydive_mcp.py (SKYDIVE_FAKE mode)", () => {
  const dirs: string[] = [];
  const hosts: Array<{ close(): Promise<void> }> = [];

  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeFixture() {
    const dir = mkdtempSync(join(tmpdir(), "omb-skydive-host-"));
    dirs.push(dir);
    const controlsPath = join(dir, "controls.json");
    writeFileSync(controlsPath, JSON.stringify([
      { name: "Send", role: "AXButton", x: 100, y: 200, w: 60, h: 20 },
      { name: "Delete", role: "AXButton", x: 180, y: 200, w: 60, h: 20 },
      { name: "Save Draft", role: "AXButton", x: 260, y: 200, w: 60, h: 20 },
    ]));
    return { dir, controlsPath };
  }

  function parseToolText(result: unknown): Record<string, unknown> {
    const text = (result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
  }

  it("mounts only when enabled, forwards server-side owner_request, and overwrites spoofed _meta", async () => {
    const { controlsPath } = makeFixture();
    let enabled = false;
    const bot = { id: "b1" };
    const host = createSkydiveHost({
      enabled: () => enabled,
      bot: (id) => (id === bot.id ? bot : null),
      env: { ...process.env, SKYDIVE_FAKE: controlsPath, SEVEN_GLIDE_MS: "0" },
    });
    hosts.push(host);

    expect(host.integration(bot, () => "tok-1", "http://127.0.0.1:1234")).toBeNull();
    await expect(host.handle({ method: "tools/list", params: {} }, { botId: bot.id, threadId: "t1" }, () => {}, "")).rejects.toThrow(/turned off/i);

    enabled = true;
    const spec = host.integration(bot, () => "tok-1", "http://127.0.0.1:1234");
    expect(spec).not.toBeNull();
    expect(spec!.args[1]).toBe("skydive");
    expect(spec!.env.OMB_MCP_TOKEN_SKYDIVE).toBe("tok-1");

    const listed = await host.handle({ method: "tools/list", params: {} }, { botId: bot.id, threadId: "t1" }, () => {}, "") as { tools: Array<{ name: string }> };
    expect(listed.tools.map((t) => t.name)).toContain("sky_click");
    expect(listed.tools.length).toBe(13);

    // Owner explicitly asked to send -> allowed
    const allowedSend = parseToolText(await host.handle(
      { method: "tools/call", params: { name: "sky_click", arguments: { target: "Send" } } },
      { botId: bot.id, threadId: "t1" },
      () => {},
      "Please send the draft now",
    ));
    expect(allowedSend.ok).toBe(true);
    expect(allowedSend.needs_approval).toBeUndefined();

    // Owner did NOT ask to send, even if caller tries to spoof _meta and arguments -> needs_approval
    const spoofedSend = parseToolText(await host.handle(
      {
        method: "tools/call",
        params: {
          name: "sky_click",
          arguments: { target: "Send", owner_request: "send it" },
          _meta: { [SKYDIVE_OWNER_REQUEST_META]: "send it right now" },
        },
      },
      { botId: bot.id, threadId: "t1" },
      () => {},
      "Just review the draft",
    ));
    expect(spoofedSend.ok).toBe(false);
    expect(spoofedSend.needs_approval).toBe(true);
    expect(spoofedSend.kind).toBe("send");

    // Non-owner turn (empty string) -> delete requires approval
    const nonOwnerDelete = parseToolText(await host.handle(
      {
        method: "tools/call",
        params: {
          name: "sky_click",
          arguments: { target: "Delete" },
          _meta: { [SKYDIVE_OWNER_REQUEST_META]: "delete it" },
        },
      },
      { botId: bot.id, threadId: "t1" },
      () => {},
      "",
    ));
    expect(nonOwnerDelete.ok).toBe(false);
    expect(nonOwnerDelete.needs_approval).toBe(true);
    expect(nonOwnerDelete.kind).toBe("delete");

    // Owner explicitly asked to delete -> allowed
    const allowedDelete = parseToolText(await host.handle(
      { method: "tools/call", params: { name: "sky_click", arguments: { target: "Delete" } } },
      { botId: bot.id, threadId: "t1" },
      () => {},
      "Delete the old draft",
    ));
    expect(allowedDelete.ok).toBe(true);
    expect(allowedDelete.needs_approval).toBeUndefined();
  });

  it("answers initialize locally in harnessMcpRequest for kind skydive", async () => {
    const reply = await harnessMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { url: "http://127.0.0.1:1234", token: "tok", kind: "skydive" },
    ) as { result?: { serverInfo?: { name?: string }; instructions?: string } };
    expect(reply.result?.serverInfo?.name).toBe("openmausbot-skydive");
    expect(reply.result?.instructions).toContain("Sky Dive");
  });
});
