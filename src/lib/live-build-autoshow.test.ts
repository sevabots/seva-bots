// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { LiveBuildProjectState } from "../../shared/live-build";
import { createAutoShow, ownerIsTyping } from "./live-build-autoshow";
import { showComputerPanelBuildView, takeComputerPanelBuildView, takeComputerPanelTabFocus } from "./computer-panel-focus";
import { readComputerPanelView, writeComputerPanelView } from "./computer-panel-view";

const project = (stage: string | null, id = "0123456789ab"): LiveBuildProjectState => ({
  id, name: "p", root: "/p", kind: "web", revisions: [], changes: [], onScreen: null, candidate: null, lastError: null, previewOrigin: null, ios: null,
  activity: stage ? [{ botId: "b", botName: "Khoj", action: "writing a.ts", file: "a.ts", stage, at: 1, revision: null, threadId: null, messageId: null }] : [],
}) as never;

describe("Live Build shows itself when a bot starts writing", () => {
  it("shows once per burst, again only after a quiet frame", () => {
    const show = vi.fn();
    const handle = createAutoShow(show, () => false);
    expect(handle(project("writing"))).toBe(true);
    expect(handle(project("saved"))).toBe(false);
    expect(handle(project("building"))).toBe(false);
    expect(handle(project("writing"))).toBe(true);
    expect(show).toHaveBeenCalledTimes(2);
  });
  it("does nothing while the owner is typing, and shows at the next frame once they stop", () => {
    const show = vi.fn();
    let typing = true;
    const handle = createAutoShow(show, () => typing);
    expect(handle(project("writing"))).toBe(false);
    expect(show).not.toHaveBeenCalled();
    typing = false;
    expect(handle(project("writing"))).toBe(true);
  });
  it("ignores a project with nobody writing", () => {
    const show = vi.fn();
    expect(createAutoShow(show, () => false)(project(null))).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });
  it("sees a text field, a textarea and an editable area as typing", () => {
    for (const html of ["<input>", "<textarea></textarea>", "<div contenteditable='true' tabindex='0'></div>"]) {
      document.body.innerHTML = html;
      (document.body.firstElementChild as HTMLElement).focus();
      expect(ownerIsTyping()).toBe(true);
    }
    document.body.innerHTML = "<button>x</button>";
    (document.body.firstElementChild as HTMLElement).focus();
    expect(ownerIsTyping()).toBe(false);
  });
  it("queues a one-shot build view when the panel is closed, without stealing focus or overwriting the saved tab", () => {
    localStorage.clear();
    writeComputerPanelView("scout", "browser");
    expect(showComputerPanelBuildView("scout")).toBe(false);
    expect(takeComputerPanelTabFocus("scout")).toBe(false);
    expect(takeComputerPanelBuildView("scout")).toBe(true);
    expect(takeComputerPanelBuildView("scout")).toBe(false);
    expect(readComputerPanelView("scout")).toBe("browser");
  });
});
