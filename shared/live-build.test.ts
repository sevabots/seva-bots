import { describe, expect, it } from "vitest";
import * as liveBuildWire from "./live-build.ts";
import type { LiveBuildPreviewMessage, LiveBuildProjectState, LiveBuildStateFrame } from "./live-build.ts";

describe("shared/live-build wire contract", () => {
  it("loads cleanly and round-trips a live-build state frame and preview message", () => {
    expect(liveBuildWire).toBeTypeOf("object");
    const project: LiveBuildProjectState = {
      id: "proj-1",
      name: "Demo",
      root: "/tmp/demo",
      kind: "web",
      revisions: [{
        id: "rev-1",
        at: 1000,
        parent: null,
        changeIds: ["chg-1"],
        botNames: ["Super Singh"],
        summary: "Initial build",
        build: { state: "passed", log: "ok" },
        test: { state: "skipped", log: "" },
        shown: true,
      }],
      changes: [{
        id: "chg-1",
        at: 999,
        file: "src/app.ts",
        botId: "bot-1",
        botName: "Super Singh",
        threadId: "th-1",
        messageId: "msg-1",
        tool: "Edit",
        attributed: true,
        revision: "rev-1",
        diff: "+export const ok = true;",
        added: 1,
        removed: 0,
        summary: "Update app.ts",
      }],
      activity: [{
        botId: "bot-1",
        botName: "Super Singh",
        action: "saved",
        file: "src/app.ts",
        stage: "running",
        at: 1000,
        revision: "rev-1",
        threadId: "th-1",
        messageId: "msg-1",
      }],
      onScreen: "rev-1",
      candidate: null,
      lastError: null,
      previewOrigin: "http://127.0.0.1:4173",
      ios: null,
    };
    const frame: LiveBuildStateFrame = { kind: "livebuild", project };
    const ready: LiveBuildPreviewMessage = { livebuild: "ready", revision: "rev-1" };

    expect(JSON.parse(JSON.stringify(frame))).toEqual(frame);
    expect(JSON.parse(JSON.stringify(ready))).toEqual(ready);
  });
});
