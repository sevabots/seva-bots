import { redactSecretsInText } from "./redact.ts";
import type { Message, Store } from "./store.ts";

export const honestDoneEnabled = (config?: { features?: { honestDone?: boolean } }): boolean => config?.features?.honestDone !== false;

const CLAIM = /\b(done|updated|fixed|created|completed|finished)\b|ਹੋ ਗਿਆ|ਕਰ ਦਿੱਤੀ|ਪੂਰਾ|ਅੱਪਡੇਟ/i;
const ADMITS = /\b(fail(?:ed|ure|s)?|error|couldn[’']?t|could not|did not|didn[’']?t|haven[’']?t|hasn[’']?t|cannot|can[’']?t|unable|blocked|denied|refused|retry|not (?:yet )?(?:done|finished|saved|updated|fixed|created|completed|able))\b|ਗਲਤੀ|ਫੇਲ੍ਹ|ਨਹੀਂ|ਅਸਫਲ|ਰੱਦ/i;

function failure(tool: NonNullable<Message["tool"]>): string | undefined {
  const output = tool.output ?? "";
  let result: Record<string, unknown> = {};
  try { result = JSON.parse(output); } catch {}
  const exit = result?.exit_code ?? result?.exitCode;
  const expected = typeof result?.exit_code_meaning === "string" && /not an error/i.test(result.exit_code_meaning);
  const statusFailed = /^(?:error|failed|refused)$/.test(String(result?.status ?? ""));
  const refused = /\b(?:refused|permission denied)\b/i.test(output);
  const nonzero = !expected && (typeof exit === "number" && exit !== 0 || /\bexit(?:ed)?(?: with)?(?: code| status|_code)?[ :=]+[1-9]\d*\b/i.test(output));
  if (tool.ok !== false && !result?.isError && !result?.is_error && !result?.error && !statusFailed && !nonzero && !refused && !/^(?:error|failed)\s*:/i.test(output)) return;
  return redactSecretsInText(String(result?.error || output || "Tool failed")).replace(/\s+/g, " ").slice(0, 160);
}

export function honestDoneNote(messages: readonly Message[], turnId: string, reply: Message): string | undefined {
  const text = reply.text ?? "";
  const admissions = text.replace(/\b(?:no|zero|0) (?:errors?|failures?|failed)\b|\bnothing failed\b/gi, "");
  if (!CLAIM.test(text) || ADMITS.test(admissions)) return;
  const failed = new Map<string, string>();
  for (const message of messages) {
    if (message.turnId !== turnId || message.from?.botId !== reply.from?.botId || !message.tool?.itemId) continue;
    const tool = message.tool;
    const error = failure(tool);
    let key = tool.name;
    try { if (typeof JSON.parse(tool.input ?? "{}").command === "string") key = "shell"; } catch {}
    if (error) failed.set(key, `${redactSecretsInText(tool.name).slice(0, 80)}: ${error}`);
    else if (tool.ok === true) failed.delete(key);
  }
  if (!failed.size) return;
  const detail = [...failed.values()].slice(0, 3).join("; ") + (failed.size > 3 ? `; ${failed.size - 3} more failed tools` : "");
  return `⚠ Tool check: ${detail}. The work may be incomplete.` + (/[\u0A00-\u0A7F]/.test(text) ? "\n⚠ ਕੋਈ ਕਦਮ ਫੇਲ੍ਹ ਹੋਇਆ ਸੀ — ਕੰਮ ਸ਼ਾਇਦ ਪੂਰਾ ਨਹੀਂ ਹੋਇਆ।" : "");
}

export function guardHonestDone(store: Pick<Store, "activePath" | "patchMessage" | "appendMessage">, threadId: string, turnId: string): string | undefined {
  const messages = store.activePath(threadId);
  const reply = messages.findLast((message) => message.turnId === turnId && message.role === "bot" && message.kind === "text");
  if (!reply || reply.text?.includes("⚠ Tool check:")) return;
  const note = honestDoneNote(messages, turnId, reply);
  if (!note) return;
  const text = `${reply.text}\n\n${note}`;
  store.patchMessage(threadId, reply.id, { text, turnSucceeded: false });
  store.appendMessage(threadId, { role: "bot", kind: "activity", turnId, from: reply.from, tool: { name: "honest-done", ok: false, output: note } });
  return text;
}
