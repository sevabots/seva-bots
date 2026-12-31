import { describe, expect, it, vi } from "vitest";
import { guardHonestDone, honestDoneEnabled, honestDoneNote } from "./honest-done.ts";
import { Store, type Message } from "./store.ts";
import { closeMessageDb } from "./message-db.ts";
const tool = (ok: boolean, output = "missing path"): Message => ({ id: "tool", at: 1, role: "bot", kind: "activity", turnId: "turn", tool: { name: "write_file", itemId: "call", ok, output } });
const reply = (text = "Done, updated the file."): Message => ({ id: "reply", at: 2, role: "bot", kind: "text", turnId: "turn", text });
describe("honestDone", () => {
  it("names a failed write and its error", () => { expect(honestDoneNote([tool(false)], "turn", reply())).toContain("write_file: missing path"); });
  it("adds Punjabi for a Gurmukhi claim", () => { expect(honestDoneNote([tool(false)], "turn", reply("ਫਾਈਲ ਅੱਪਡੇਟ ਕਰ ਦਿੱਤੀ, ਪੂਰਾ ਹੋ ਗਿਆ।"))).toContain("ਫੇਲ੍ਹ"); });
  it("leaves admissions alone", () => {
    for (const text of ["The write failed, so nothing was updated.", "I could not write it; nothing was updated.", "The file is not updated yet.", "ਫਾਈਲ ਵਿੱਚ ਗਲਤੀ ਆਈ।"]) expect(honestDoneNote([tool(false)], "turn", reply(text))).toBeUndefined();
  });
  it("clears failures after a successful retry of the same tool", () => { expect(honestDoneNote([tool(false), tool(true, "saved")], "turn", reply())).toBeUndefined(); });
  it("leaves clean turns untouched", () => { expect(honestDoneNote([tool(true, "saved")], "turn", reply())).toBeUndefined(); });
  it("stores the warning in the reply and work log", () => {
    const messages = [tool(false), reply()];
    const store = { activePath: () => messages, patchMessage: vi.fn((_thread, id, patch) => Object.assign(messages.find(m => m.id === id)!, patch)), appendMessage: vi.fn() };
    guardHonestDone(store as unknown as Parameters<typeof guardHonestDone>[0], "thread", "turn");
    expect(messages[1].text).toContain("⚠ Tool check:");
    expect(messages[1].turnSucceeded).toBe(false);
    expect(store.appendMessage).toHaveBeenCalledWith("thread", expect.objectContaining({ tool: expect.objectContaining({ name: "honest-done", ok: false }) }));
  });
  it("recognizes nonzero exits and refused results even when the transport succeeds", () => {
    for (const output of ['{"exit_code":2}', '{"error":"refused"}', '{"status":"error"}', "permission denied"]) expect(honestDoneNote([tool(true, output)], "turn", reply())).toBeDefined();
  });
  it("does not clear a failure on an unfinished retry or another turn", () => {
    expect(honestDoneNote([tool(false), { ...tool(true), turnId: "other" }], "turn", reply())).toBeDefined();
  });
});

it("persists the warning and log through a store reload", () => {
  const selection = () => ({ instanceId: "fake", model: "fake" });
  const store = new Store(selection);
  const bot = store.createBot({ name: "Guard fixture" });
  const { id: _toolId, at: _toolAt, ...step } = tool(false);
  const { id: _replyId, at: _replyAt, ...answer } = reply();
  store.appendMessage(bot.threadId, step);
  store.appendMessage(bot.threadId, answer);
  guardHonestDone(store, bot.threadId, "turn");
  closeMessageDb();
  const reloaded = new Store(selection).activePath(bot.threadId);
  expect(reloaded.findLast(m => m.kind === "text")?.text).toContain("write_file: missing path");
  expect(reloaded.find(m => m.tool?.name === "honest-done")?.tool?.output).toContain("write_file: missing path");
});

it("defaults the guard on and preserves explicit opt-out", () => {
  expect(honestDoneEnabled()).toBe(true);
  expect(honestDoneEnabled({ features: {} })).toBe(true);
  expect(honestDoneEnabled({ features: { honestDone: false } })).toBe(false);
});
it("clears a native shell failure when a retry uses a different command", () => {
  const first = tool(false); first.tool!.name = "write a.txt"; first.tool!.input = '{"command":"write a.txt"}';
  const retry = tool(true, "saved"); retry.tool!.name = "write ./a.txt"; retry.tool!.input = '{"command":"write ./a.txt"}';
  expect(honestDoneNote([first, retry], "turn", reply())).toBeUndefined();
});
it("does not warn about an explicitly expected exit status", () => {
  expect(honestDoneNote([tool(true, '{"exit_code":1,"exit_code_meaning":"No matches, not an error"}')], "turn", reply())).toBeUndefined();
});

it("persists the warning and log through a store reload", () => {
  const selection = () => ({ instanceId: "fake", model: "fake" });
  const store = new Store(selection);
  const bot = store.createBot({ name: "Guard fixture" });
  const { id: _toolId, at: _toolAt, ...step } = tool(false);
  const { id: _replyId, at: _replyAt, ...answer } = reply();
  store.appendMessage(bot.threadId, step);
  store.appendMessage(bot.threadId, answer);
  guardHonestDone(store, bot.threadId, "turn");
  closeMessageDb();
  const reloaded = new Store(selection).activePath(bot.threadId);
  expect(reloaded.findLast(m => m.kind === "text")?.text).toContain("write_file: missing path");
  expect(reloaded.find(m => m.tool?.name === "honest-done")?.tool?.output).toContain("write_file: missing path");
});

it("defaults the guard on and preserves explicit opt-out", () => {
  expect(honestDoneEnabled()).toBe(true);
  expect(honestDoneEnabled({ features: {} })).toBe(true);
  expect(honestDoneEnabled({ features: { honestDone: false } })).toBe(false);
});
it("clears a native shell failure when a retry uses a different command", () => {
  const first = tool(false); first.tool!.name = "write a.txt"; first.tool!.input = '{"command":"write a.txt"}';
  const retry = tool(true, "saved"); retry.tool!.name = "write ./a.txt"; retry.tool!.input = '{"command":"write ./a.txt"}';
  expect(honestDoneNote([first, retry], "turn", reply())).toBeUndefined();
});
it("does not warn about an explicitly expected exit status", () => {
  expect(honestDoneNote([tool(true, '{"exit_code":1,"exit_code_meaning":"No matches, not an error"}')], "turn", reply())).toBeUndefined();
});

