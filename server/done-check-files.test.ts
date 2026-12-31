import { describe, expect, it } from "vitest";
import { outsideWrites } from "./done-check-files.ts";

describe("outsideWrites", () => {
  const cwd = "/work/bot";

  it("collects unique absolute paths written outside cwd for the matching turn", () => {
    const rows = [
      { id: "1", at: 1, kind: "activity", turnId: "t1", tool: { name: "Write", input: { file_path: "/work/other/a.ts" } } },
      { id: "2", at: 2, kind: "activity", turnId: "t1", tool: { name: "Edit", input: { file_path: "/work/other/a.ts" } } },
      { id: "3", at: 3, kind: "activity", turnId: "t1", tool: { name: "Bash", input: { command: "echo hi > /tmp/out.txt", cwd } } },
    ];
    expect(outsideWrites(rows, "t1", cwd)).toEqual(["/work/other/a.ts", "/tmp/out.txt"]);
  });

  it("ignores writes inside cwd, other turns, failed writes, and streaming proposals", () => {
    const rows = [
      { id: "1", at: 1, kind: "activity", turnId: "t1", tool: { name: "Write", input: { file_path: "/work/bot/src/index.ts" } } },
      { id: "2", at: 2, kind: "activity", turnId: "t2", tool: { name: "Write", input: { file_path: "/work/other/wrong-turn.ts" } } },
      { id: "3", at: 3, kind: "activity", turnId: "t1", ok: false, tool: { name: "Write", input: { file_path: "/work/other/failed.ts" } } },
      { id: "4", at: 4, kind: "activity", turnId: "t1", tool: { name: "Write", streaming: true, input: { file_path: "/work/other/proposed.ts" } } },
      { id: "5", at: 5, kind: "activity", turnId: "t1", tool: { name: "Write", input: { file_path: "/work/bot-sibling/file.ts" } } },
    ];
    expect(outsideWrites(rows, "t1", cwd)).toEqual(["/work/bot-sibling/file.ts"]);
  });

  it("treats all absolute writes as outside when cwd is empty", () => {
    const rows = [
      { id: "1", at: 1, kind: "activity", turnId: "t1", tool: { name: "Write", input: { file_path: "/work/bot/a.ts" } } },
    ];
    expect(outsideWrites(rows, "t1", "")).toEqual(["/work/bot/a.ts"]);
  });
});
