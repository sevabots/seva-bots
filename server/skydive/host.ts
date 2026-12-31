// Server-side host for the local Sky Dive stdio MCP link (skydive/skydive_mcp.py).
// Keeps one long-lived Python child process with SEVEN_GLIDE_MS=0, starts it lazily on first use,
// and injects params._meta["skydive/owner_request"] strictly from server-side turn provenance.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { TurnKind } from "../agents-turn.ts";
import { HARNESS_CALL_BUDGET_MS } from "../harness-budget.ts";
import { harnessMcpTokenEnv } from "../harness-mcp-token.ts";
import type { WorkOrigin } from "../peer-provenance.ts";
import { AGENTS_NODE_FLAG, SERVER_ROOT, SPAWNED_PROXIES } from "../proxy-paths.ts";
import {
  SKYDIVE_INTERNAL_MCP_PATH,
  SKYDIVE_INSTRUCTIONS,
  SKYDIVE_MCP_SERVER,
  SKYDIVE_OWNER_REQUEST_META,
  SKYDIVE_PROMPT,
} from "./instructions.ts";

export { SKYDIVE_INTERNAL_MCP_PATH, SKYDIVE_MCP_SERVER, SKYDIVE_OWNER_REQUEST_META };

const MAX_LINE_BYTES = 16 * 1024 * 1024;
const INIT_TIMEOUT_MS = 15_000;

export interface SkydiveBot {
  id: string;
  computer?: string;
  toolsOff?: readonly string[];
}

export interface SkydiveOwnerMessage {
  id: string;
  role: string;
  kind?: string;
  text?: string;
  peerAsk?: unknown;
  relayed?: boolean;
  aside?: boolean;
  automated?: boolean;
  via?: string;
}

export interface SkydiveDirectRequest {
  generation: string;
  generations: ReadonlySet<string>;
  messageId?: string;
  origin?: WorkOrigin;
  personLine?: true;
  automation?: string;
  kind?: TurnKind;
  stopped?: boolean;
}

export interface SkydiveOwnerResolutionInput {
  capability: {
    threadId: string;
    generation: string;
    depth: number;
    roomHandoffId?: string;
    externalRuntime?: unknown;
  };
  origin: WorkOrigin;
  directRequest?: SkydiveDirectRequest;
  roomRequestMessageId?: string;
  guestDriven?: boolean;
  confined?: boolean;
  apiFenced?: boolean;
  linkLimited?: boolean;
  findMessage(messageId: string): SkydiveOwnerMessage | undefined;
}

function verifiedOwnerMessageText(message: SkydiveOwnerMessage | undefined): string {
  if (!message) return "";
  if (
    message.role !== "user"
    || message.kind !== "text"
    || message.peerAsk
    || message.relayed
    || message.aside
    || message.automated
    || message.via === "api"
  ) {
    return "";
  }
  return typeof message.text === "string" ? message.text : "";
}

/** Server-side only: returns the owner's own request text for a direct or room turn initiated by the owner,
 * and "" for any bot-to-bot handoff, routine, webhook, relayed, API, guest, or confined turn. */
export function resolveSkydiveOwnerRequest(input: SkydiveOwnerResolutionInput): string {
  const { capability, origin, directRequest, roomRequestMessageId, guestDriven, confined, apiFenced, linkLimited, findMessage } = input;
  if (
    capability.externalRuntime
    || capability.roomHandoffId
    || capability.depth > 0
    || guestDriven
    || confined
    || apiFenced
    || linkLimited
  ) {
    return "";
  }
  if (origin.kind !== "user") return "";

  if (directRequest) {
    if (
      directRequest.stopped
      || !directRequest.generations.has(capability.generation)
      || directRequest.origin?.kind !== "user"
      || directRequest.personLine !== true
      || directRequest.automation !== undefined
      || (directRequest.kind !== undefined && directRequest.kind !== "person" && directRequest.kind !== "continuation")
      || !directRequest.messageId
    ) {
      return "";
    }
    return verifiedOwnerMessageText(findMessage(directRequest.messageId));
  }

  if (roomRequestMessageId) {
    return verifiedOwnerMessageText(findMessage(roomRequestMessageId));
  }

  return "";
}

export interface SkydiveHostDeps {
  enabled(): boolean;
  bot(id: string): SkydiveBot | null | undefined;
  /** Path to skydive/skydive_mcp.py; defaults to <repoRoot>/skydive/skydive_mcp.py or OMB_SKYDIVE_SCRIPT. */
  scriptPath?: string;
  /** Python binary; defaults to OMB_SKYDIVE_PYTHON or /usr/bin/python3 on macOS else python3. */
  pythonBin?: string;
  /** Extra env for the spawned Python process (merged on top of process.env, with SEVEN_GLIDE_MS defaulting to "0"). */
  env?: NodeJS.ProcessEnv;
  /** Per-call timeout (ms). */
  callTimeoutMs?: number;
}

interface PendingRpc {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function defaultSkydiveScriptPath(
  env: NodeJS.ProcessEnv = process.env,
  options?: { serverRoot?: string; exists?: (path: string) => boolean },
): string {
  const override = env.OMB_SKYDIVE_SCRIPT?.trim();
  if (override) return override;
  const serverRoot = options?.serverRoot ?? SERVER_ROOT;
  const exists = options?.exists ?? existsSync;
  const resourcesPath = env.OMB_RESOURCES_PATH?.trim();
  const candidates = [
    // Packaged Electron desktop bundle (Contents/Resources/skydive/skydive_mcp.py)
    ...(resourcesPath ? [join(resourcesPath, "skydive", "skydive_mcp.py")] : []),
    // Standalone packaged dist-server bundle (<dist-server>/skydive/skydive_mcp.py)
    join(serverRoot, "skydive", "skydive_mcp.py"),
    // Dev repo checkout (<repo>/server -> <repo>/skydive/skydive_mcp.py) or sibling Resources/skydive
    join(serverRoot, "..", "skydive", "skydive_mcp.py"),
  ];
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }
  return candidates[candidates.length - 1];
}

export function defaultSkydivePython(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const override = env.OMB_SKYDIVE_PYTHON?.trim();
  if (override) return override;
  if (platform === "darwin" && existsSync("/usr/bin/python3")) return "/usr/bin/python3";
  return "python3";
}

function failedToolResult(message: string): { content: Array<{ type: "text"; text: string }>; isError: true } {
  return { content: [{ type: "text", text: message }], isError: true };
}

export function createSkydiveHost(deps: SkydiveHostDeps) {
  const envBase = deps.env ?? process.env;
  const scriptPath = deps.scriptPath ?? defaultSkydiveScriptPath(envBase);
  const pythonBin = deps.pythonBin ?? defaultSkydivePython(envBase);
  const callTimeoutMs = deps.callTimeoutMs ?? HARNESS_CALL_BUDGET_MS;

  let child: ChildProcessWithoutNullStreams | null = null;
  let readyPromise: Promise<ChildProcessWithoutNullStreams> | null = null;
  let nextId = 1;
  let stdoutBuf = Buffer.alloc(0);
  const pending = new Map<number, PendingRpc>();

  const rejectAllPending = (reason: Error) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) entry.signal.removeEventListener("abort", entry.onAbort);
      entry.reject(reason);
    }
  };

  const resetChild = (proc: ChildProcessWithoutNullStreams, reason: string) => {
    if (child === proc) {
      child = null;
      readyPromise = null;
      stdoutBuf = Buffer.alloc(0);
    }
    rejectAllPending(new Error(reason));
  };

  const handleStdout = (proc: ChildProcessWithoutNullStreams, chunk: Buffer) => {
    if (proc !== child) return;
    stdoutBuf = Buffer.concat([stdoutBuf, chunk]);
    let nl: number;
    while ((nl = stdoutBuf.indexOf(10)) !== -1) {
      const line = stdoutBuf.subarray(0, nl).toString("utf8").trim();
      stdoutBuf = stdoutBuf.subarray(nl + 1);
      if (!line) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(msg) || typeof msg.id !== "number") continue;
      const entry = pending.get(msg.id);
      if (!entry) continue;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) entry.signal.removeEventListener("abort", entry.onAbort);
      if (isRecord(msg.error)) {
        const errMsg = typeof msg.error.message === "string" ? msg.error.message : "Sky Dive RPC error";
        entry.reject(new Error(errMsg));
      } else {
        entry.resolve(msg.result);
      }
    }
    if (stdoutBuf.length > MAX_LINE_BYTES) {
      stdoutBuf = Buffer.alloc(0);
      try { proc.kill("SIGTERM"); } catch { /* ignore */ }
      resetChild(proc, "Sky Dive response exceeded size limit.");
    }
  };

  const sendRpc = (
    proc: ChildProcessWithoutNullStreams,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<unknown> => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Sky Dive call was cancelled."));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      if (!pending.delete(id)) return;
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      reject(new Error(`Sky Dive did not answer ${method} within ${timeoutMs / 1000}s.`));
    }, timeoutMs);
    timer.unref?.();
    const onAbort = signal
      ? () => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        reject(new Error("Sky Dive call was cancelled."));
      }
      : undefined;
    if (signal && onAbort) signal.addEventListener("abort", onAbort, { once: true });
    pending.set(id, { resolve, reject, timer, onAbort, signal });
    const frame = `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
    try {
      proc.stdin.write(frame, (err) => {
        if (err && pending.delete(id)) {
          clearTimeout(timer);
          if (signal && onAbort) signal.removeEventListener("abort", onAbort);
          reject(err);
        }
      });
    } catch (err) {
      if (pending.delete(id)) {
        clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });

  const ensureReady = async (): Promise<ChildProcessWithoutNullStreams> => {
    if (readyPromise && child && child.exitCode === null && !child.killed) {
      return readyPromise;
    }
    if (!existsSync(scriptPath)) {
      throw new Error(`Sky Dive script not found at ${scriptPath}.`);
    }
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...deps.env,
      SEVEN_GLIDE_MS: deps.env?.SEVEN_GLIDE_MS ?? process.env.SEVEN_GLIDE_MS ?? "0",
      PYTHONUNBUFFERED: "1",
    };
    const proc = spawn(pythonBin, [scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnv,
      windowsHide: true,
    });
    child = proc;
    stdoutBuf = Buffer.alloc(0);
    proc.stdout.on("data", (chunk: Buffer) => handleStdout(proc, chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) console.warn(`[skydive] ${text}`);
    });
    proc.on("error", (err) => resetChild(proc, `Sky Dive failed to start: ${err.message}`));
    proc.on("exit", (code, sig) => resetChild(proc, `Sky Dive exited (${sig ?? code ?? "unknown"}).`));

    const init = sendRpc(proc, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "sevabots", version: "1" },
    }, INIT_TIMEOUT_MS).then(() => proc, (err) => {
      try { proc.kill("SIGTERM"); } catch { /* ignore */ }
      resetChild(proc, err instanceof Error ? err.message : String(err));
      throw err;
    });
    readyPromise = init;
    return init;
  };

  const mounts = (bot: SkydiveBot | null | undefined): boolean => {
    if (!deps.enabled() || !bot) return false;
    if (bot.computer === "off") return false;
    if (bot.toolsOff?.includes(SKYDIVE_MCP_SERVER)) return false;
    return existsSync(scriptPath);
  };

  return {
    mounts,
    available: () => deps.enabled() && existsSync(scriptPath),
    scriptPath,
    prompt: () => SKYDIVE_PROMPT,

    integration(
      bot: SkydiveBot | null | undefined,
      mint: () => string,
      harnessUrl: string,
    ): { command: string; args: string[]; env: Record<string, string> } | null {
      if (!mounts(bot)) return null;
      return {
        command: process.execPath,
        args: [SPAWNED_PROXIES.harnessMcp, SKYDIVE_MCP_SERVER],
        env: {
          ...AGENTS_NODE_FLAG,
          [harnessMcpTokenEnv(SKYDIVE_MCP_SERVER)]: mint(),
          OMB_HARNESS_URL: harnessUrl,
        },
      };
    },

    async handle(
      body: unknown,
      capability: { botId: string; threadId: string },
      assertActive: () => void,
      ownerRequest: string,
      signal?: AbortSignal,
    ): Promise<unknown> {
      if (!deps.enabled()) {
        throw Object.assign(new Error("Sky Dive is turned off in configuration."), { status: 403 });
      }
      const bot = deps.bot(capability.botId);
      if (!bot) {
        throw Object.assign(new Error("This bot no longer exists."), { status: 404 });
      }
      if (!mounts(bot)) {
        throw Object.assign(new Error("Sky Dive is turned off for this bot."), { status: 403 });
      }
      const request = isRecord(body) ? body : {};
      const method = request.method;
      if (method !== "tools/list" && method !== "tools/call") {
        throw Object.assign(new Error("unsupported Sky Dive method"), { status: 400 });
      }
      assertActive();
      const proc = await ensureReady();
      assertActive();

      if (method === "tools/list") {
        const listed = await sendRpc(proc, "tools/list", {}, callTimeoutMs, signal);
        assertActive();
        if (isRecord(listed)) {
          return { ...listed, instructions: SKYDIVE_INSTRUCTIONS };
        }
        return listed;
      }

      const rawParams = isRecord(request.params) ? request.params : {};
      if (typeof rawParams.name !== "string" || !rawParams.name.trim()) {
        return failedToolResult("Missing Sky Dive tool name.");
      }
      const args = isRecord(rawParams.arguments) ? rawParams.arguments : {};
      // Server-side provenance only: overwrite any caller-supplied _meta["skydive/owner_request"].
      const rawMeta = isRecord(rawParams._meta) ? { ...rawParams._meta } : {};
      rawMeta[SKYDIVE_OWNER_REQUEST_META] = ownerRequest;
      const result = await sendRpc(
        proc,
        "tools/call",
        { name: rawParams.name, arguments: args, _meta: rawMeta },
        callTimeoutMs,
        signal,
      );
      assertActive();
      return result;
    },

    async close(): Promise<void> {
      const proc = child;
      child = null;
      readyPromise = null;
      stdoutBuf = Buffer.alloc(0);
      rejectAllPending(new Error("Sky Dive closed."));
      if (!proc || proc.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(killTimer);
          resolve();
        };
        const killTimer = setTimeout(() => {
          try { proc.kill("SIGKILL"); } catch { /* ignore */ }
          done();
        }, 2_000);
        killTimer.unref?.();
        proc.once("exit", done);
        try { proc.stdin.end(); } catch { /* ignore */ }
        try { proc.kill("SIGTERM"); } catch { done(); }
      });
    },
  };
}
