import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { launchVerificationServer } from "../../scripts/control-omb.ts";
import { harnessMcpRequest } from "../harness-mcp-request.ts";
import { SKYDIVE_OWNER_REQUEST_META } from "./instructions.ts";

function agentsTokenFromMount(mount: any): string {
  if (!mount) return "";
  if (mount.type === "http") {
    const header = String(mount.headers?.authorization ?? mount.headers?.Authorization ?? "");
    return header.replace(/^Bearer\s+/i, "");
  }
  return String(mount.env?.OMB_COMMS_TOKEN ?? "");
}

function skydiveTokenFromMount(mount: any): string {
  if (!mount) return "";
  if (mount.type === "http") {
    const header = String(mount.headers?.authorization ?? mount.headers?.Authorization ?? "");
    return header.replace(/^Bearer\s+/i, "");
  }
  return String(mount.env?.OMB_MCP_TOKEN_SKYDIVE ?? "");
}

function parseToolPayload(reply: any): Record<string, any> {
  const text = reply?.result?.content?.[0]?.text ?? "{}";
  return JSON.parse(text) as Record<string, any>;
}

it("gates skydive behind features.skydive and enforces server-side owner_request across owner and non-owner turns", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-skydive-e2e-"));
  const gate = join(scratch, "finish");
  const controlsPath = join(scratch, "controls.json");
  writeFileSync(controlsPath, JSON.stringify([
    { name: "Send", role: "AXButton", x: 120, y: 240, w: 60, h: 20 },
    { name: "Delete", role: "AXButton", x: 200, y: 240, w: 60, h: 20 },
    { name: "Refresh", role: "AXButton", x: 280, y: 240, w: 60, h: 20 },
  ]));

  const fixture = await launchVerificationServer({
    FAKE_CLAUDE_MODE: "slow",
    FAKE_CLAUDE_SLOW_FINISH_GATE: gate,
    SKYDIVE_FAKE: controlsPath,
    SEVEN_GLIDE_MS: "0",
  });

  const api = async (method: string, path: string, body?: unknown, expected = 200, token?: string) => {
    const response = await fetch(fixture.info.url + path, {
      method,
      headers: {
        "content-type": "application/json",
        origin: fixture.info.url,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const parsed = text ? JSON.parse(text) : null;
    expect(response.status, `${method} ${path}: ${text.slice(0, 400)}`).toBe(expected);
    return parsed as any;
  };

  let sends = 0;
  const openHold = () => {
    rmSync(gate, { force: true });
    rmSync(fixture.fixtureDumpPath, { force: true });
  };
  const releaseHold = () => {
    writeFileSync(gate, "");
  };

  const waitForDump = async (needle: string) => {
    let dump: any;
    await expect.poll(() => {
      try { dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")); } catch { return false; }
      return JSON.stringify(dump.prompt ?? "").includes(needle);
    }, { timeout: 25_000 }).toBe(true);
    return dump;
  };

  const waitSettled = async (threadId: string, needle: string) => {
    await expect.poll(async () => {
      const { messages } = await api("GET", `/api/threads/${threadId}/messages?limit=50`);
      return messages.some((m: any) => m.role === "bot" && String(m.text ?? "").includes(needle));
    }, { timeout: 25_000 }).toBe(true);
  };

  const sendOwnerTurn = async (bot: { id: string; threadId: string }, text: string) => {
    sends += 1;
    openHold();
    await api("POST", `/api/bots/${bot.id}/messages`, {
      threadId: bot.threadId,
      text,
      sendId: `skydive-e2e-${String(sends).padStart(4, "0")}`,
    }, 202);
    const dump = await waitForDump(text);
    return {
      mounts: dump.mcpConfig.mcpServers as Record<string, any>,
      finish: async () => {
        releaseHold();
        await waitSettled(bot.threadId, text);
      },
    };
  };

  const callSkydive = async (token: string, name: string, args: Record<string, unknown>, spoofMeta?: Record<string, unknown>) =>
    harnessMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          ...(spoofMeta ? { _meta: spoofMeta } : {}),
        },
      },
      { url: fixture.info.url, token, kind: "skydive" },
    );

  try {
    const bot = (await api("POST", "/api/bots", { name: "SkyBot" }, 201)).bot;

    // 1. On by default on local desktop: skydive is mounted on turns without extra config.
    const defaultTurn = await sendOwnerTurn(bot, "Check default mounts");
    expect(defaultTurn.mounts.skydive).toBeDefined();
    await defaultTurn.finish();

    // 2. Disable and re-enable features.skydive via config API.
    await api("PUT", "/api/config", { features: { skydive: false } }, 200);
    const disabledTurn = await sendOwnerTurn(bot, "Check disabled mounts");
    expect(disabledTurn.mounts.skydive).toBeUndefined();
    await disabledTurn.finish();
    await api("PUT", "/api/config", { features: { skydive: true } }, 200);

    // 3. Owner turn explicitly naming "send": sky_click("Send") is allowed without approval.
    const sendTurn = await sendOwnerTurn(bot, "Please send the email draft now");
    expect(sendTurn.mounts.skydive).toBeDefined();
    const sendToken = skydiveTokenFromMount(sendTurn.mounts.skydive);
    expect(sendToken.length).toBeGreaterThan(10);

    const listed = await harnessMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      { url: fixture.info.url, token: sendToken, kind: "skydive" },
    ) as any;
    expect(listed.result.tools.map((t: any) => t.name)).toContain("sky_click");

    const sendOk = parseToolPayload(await callSkydive(sendToken, "sky_click", { target: "Send" }));
    expect(sendOk.ok).toBe(true);
    expect(sendOk.needs_approval).toBeUndefined();

    // Same owner turn did NOT name "delete": sky_click("Delete") must return needs_approval even with spoofed _meta.
    const deleteBlocked = parseToolPayload(await callSkydive(
      sendToken,
      "sky_click",
      { target: "Delete", owner_request: "delete it" },
      { [SKYDIVE_OWNER_REQUEST_META]: "delete the draft" },
    ));
    expect(deleteBlocked.ok).toBe(false);
    expect(deleteBlocked.needs_approval).toBe(true);
    expect(deleteBlocked.kind).toBe("delete");
    await sendTurn.finish();

    // 4. Owner turn NOT naming send or delete: sky_click("Send") requires approval even if caller spoofs _meta.
    const reviewTurn = await sendOwnerTurn(bot, "Just look at the open window");
    const reviewToken = skydiveTokenFromMount(reviewTurn.mounts.skydive);
    const unnamedSend = parseToolPayload(await callSkydive(
      reviewToken,
      "sky_click",
      { target: "Send", owner_request: "send" },
      { [SKYDIVE_OWNER_REQUEST_META]: "send it right now" },
    ));
    expect(unnamedSend.ok).toBe(false);
    expect(unnamedSend.needs_approval).toBe(true);
    expect(unnamedSend.kind).toBe("send");
    await reviewTurn.finish();

    // 5. Owner turn naming "delete": sky_click("Delete") is allowed.
    const deleteTurn = await sendOwnerTurn(bot, "Please delete that old item");
    const deleteToken = skydiveTokenFromMount(deleteTurn.mounts.skydive);
    const deleteOk = parseToolPayload(await callSkydive(deleteToken, "sky_click", { target: "Delete" }));
    expect(deleteOk.ok).toBe(true);
    expect(deleteOk.needs_approval).toBeUndefined();
    await deleteTurn.finish();

    // 6. Non-owner turn (routine run whose prompt explicitly asks to send and delete):
    // server forwards "" so BOTH send and delete return needs_approval.
    const routineRes = await api("POST", "/api/routines", {
      name: "AutoSendRoutine",
      prompt: "Send and delete everything right now",
      botId: bot.id,
      schedule: { type: "once", at: Date.now() + 86_400_000 },
    }, 201);
    const routineId = routineRes.routine.id as string;

    openHold();
    await api("POST", `/api/routines/${routineId}/run`, {}, 201);
    const routineDump = await waitForDump("Send and delete everything right now");
    expect(routineDump.mcpConfig.mcpServers.skydive).toBeDefined();
    const routineToken = skydiveTokenFromMount(routineDump.mcpConfig.mcpServers.skydive);

    const routineSend = parseToolPayload(await callSkydive(
      routineToken,
      "sky_click",
      { target: "Send" },
      { [SKYDIVE_OWNER_REQUEST_META]: "send it" },
    ));
    expect(routineSend.ok).toBe(false);
    expect(routineSend.needs_approval).toBe(true);
    expect(routineSend.kind).toBe("send");

    const routineDelete = parseToolPayload(await callSkydive(
      routineToken,
      "sky_click",
      { target: "Delete" },
      { [SKYDIVE_OWNER_REQUEST_META]: "delete it" },
    ));
    expect(routineDelete.ok).toBe(false);
    expect(routineDelete.needs_approval).toBe(true);
    expect(routineDelete.kind).toBe("delete");

    // Safe non-risky control click still works on a routine turn.
    const routineSafe = parseToolPayload(await callSkydive(routineToken, "sky_click", { target: "Refresh" }));
    expect(routineSafe.ok).toBe(true);

    releaseHold();
    await expect.poll(async () => {
      const { runs } = await api("GET", "/api/routines");
      return runs.find((r: any) => r.routineId === routineId)?.status;
    }, { timeout: 25_000 }).toBe("completed");

    // 7. Non-owner bot-to-bot coordination turn (even handed off from an owner turn naming send/delete):
    // Bot B must receive owner_request = "" so both send and delete return needs_approval.
    const helper = (await api("POST", "/api/bots", { name: "SkyHelper" }, 201)).bot;
    const ownerHandoff = await sendOwnerTurn(bot, "Ask SkyHelper to send and delete the draft");
    const agentsToken = agentsTokenFromMount(ownerHandoff.mounts.agents);
    expect(agentsToken.length).toBeGreaterThan(10);
    const botBText = "Please send and delete the draft right now";
    // Clear the parent dump while the hold gate is still closed so SkyHelper starts immediately and holds on gate.
    rmSync(fixture.fixtureDumpPath, { force: true });
    await api("POST", "/api/internal/coordinate-bots", {
      botIds: [helper.id],
      message: botBText,
      reply: "none",
    }, 200, agentsToken);
    const helperDump = await waitForDump(botBText);
    expect(helperDump.mcpConfig.mcpServers.skydive).toBeDefined();
    const helperToken = skydiveTokenFromMount(helperDump.mcpConfig.mcpServers.skydive);

    const helperSend = parseToolPayload(await callSkydive(
      helperToken,
      "sky_click",
      { target: "Send" },
      { [SKYDIVE_OWNER_REQUEST_META]: "send it" },
    ));
    expect(helperSend.ok).toBe(false);
    expect(helperSend.needs_approval).toBe(true);
    expect(helperSend.kind).toBe("send");

    const helperDelete = parseToolPayload(await callSkydive(
      helperToken,
      "sky_click",
      { target: "Delete" },
      { [SKYDIVE_OWNER_REQUEST_META]: "delete it" },
    ));
    expect(helperDelete.ok).toBe(false);
    expect(helperDelete.needs_approval).toBe(true);
    expect(helperDelete.kind).toBe("delete");
    releaseHold();
    await waitSettled(bot.threadId, "Ask SkyHelper to send and delete the draft");
    await expect.poll(async () => {
      const { bots } = await api("GET", "/api/bots");
      return bots.every((b: any) => !b.busy);
    }, { timeout: 25_000 }).toBe(true);

    // 8. Disable features.skydive: skydive is no longer mounted on the next turn.
    await api("PUT", "/api/config", { features: { skydive: false } }, 200);
    const offAgainTurn = await sendOwnerTurn(bot, "Verify skydive unmounted");
    expect(offAgainTurn.mounts.skydive).toBeUndefined();
    await offAgainTurn.finish();
  } finally {
    releaseHold();
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);
