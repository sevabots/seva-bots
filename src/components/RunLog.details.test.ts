// @vitest-environment happy-dom
// The work log: every tool step opens to the input it was given and the output it gave back.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DETAIL_CHARS, RunLog } from "./RunLog";
import { timelineEvents, type TimelineEvent } from "@/lib/taskTimeline";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (events: TimelineEvent[]) => act(() => root.render(createElement(RunLog, { events })));
const toggles = () => [...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];

describe("work log details", () => {
  it("carries each call's input and output, with secrets redacted", () => {
    const [event] = timelineEvents([{
      id: "a", at: 1, role: "bot", kind: "activity",
      tool: { name: "Bash", summary: "ls", ok: true, input: "curl -H 'Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'", output: "file.txt" },
    }]);
    expect(event!.output).toBe("file.txt");
    expect(event!.input).toContain("curl");
    expect(event!.input).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("starts closed, opens to the input and output on a click, and closes again", () => {
    show(timelineEvents([{ id: "a", at: 1, role: "bot", kind: "activity", tool: { name: "Bash", summary: "ls", ok: true, input: "ls -la", output: "README.md" } }]));
    const [toggle] = toggles();
    expect(toggle!.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent).not.toContain("README.md");
    act(() => toggle!.click());
    expect(toggle!.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("ls -la");
    expect(host.textContent).toContain("README.md");
    act(() => toggle!.click());
    expect(host.textContent).not.toContain("README.md");
  });

  it("says plainly when a finished step recorded no output instead of inventing one", () => {
    show(timelineEvents([{ id: "a", at: 1, role: "bot", kind: "activity", tool: { name: "Read", ok: false } }]));
    act(() => toggles()[0]!.click());
    expect(host.textContent).toContain("No output was recorded for this step.");
  });

  it("shows a long output only up to the limit", () => {
    const long = "x".repeat(DETAIL_CHARS + 500);
    show([{ id: "a", at: 1, label: "Bash", state: "complete", kind: "tool", output: long }]);
    act(() => toggles()[0]!.click());
    const pre = host.querySelector("pre")!;
    expect(pre.textContent!.length).toBeLessThan(long.length);
    expect(pre.textContent!.endsWith("…")).toBe(true);
  });

  it("gives every tool step its own toggle and none to chat lines", () => {
    show(timelineEvents([
      { id: "u", at: 1, role: "user", kind: "text", text: "hi" },
      { id: "a", at: 2, role: "bot", kind: "activity", tool: { name: "Bash", ok: true, output: "one" } },
      { id: "b", at: 3, role: "bot", kind: "activity", tool: { name: "Bash", ok: true, output: "two" } },
      { id: "r", at: 4, role: "bot", kind: "text", text: "done" },
    ]));
    expect(toggles()).toHaveLength(2);
  });
});
