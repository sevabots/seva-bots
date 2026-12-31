// A teammate's assignment runs in the receiving bot's own work thread with no user row: the brief lives only in the
// coordinator. Before this file the capture path looked for a user row, found none, and queued nothing, so a week of
// bot-to-bot work (most of the app's traffic) reached memory zero times.
import { describe, expect, it } from "vitest";

import { assignmentCaptureTurn, botHandoff, type AssignmentLike } from "./memory-capture.ts";

const THREAD = "33625860-be23-466c-b281-3ebff525b908";
const DHYAN = "c9f5991e-fe1c-4d4c-aa06-0c5e30c99616";
const SUJAAN_NODE = "root-sujaan";
const names: Record<string, string> = { [SUJAAN_NODE]: "S. Sujaan Singh" };
const senderName = (parentId: string) => names[parentId];

const node = (patch: Partial<AssignmentLike>): AssignmentLike => ({
  id: "7168d20c-f401-458c-8c29-9673aa", threadId: THREAD, botId: DHYAN, text: "Log the C1.5 result in MISSION_LOG.md",
  createdAt: 1_000, startedAt: 1_100, parentId: SUJAAN_NODE, ...patch,
});
const reply = { text: "Logged: MISSION_LOG.md line 331, n=152, net +23, REJECTED.", at: 2_000 };

describe("assignment turns become captureable bot hand-offs", () => {
  it("wraps the brief as another bot's words, never the owner's", () => {
    const turn = assignmentCaptureTurn({ threadId: THREAD, botId: DHYAN, turnId: "t1", reply, assignments: [node({})], senderName });
    expect(turn).not.toBeNull();
    expect(botHandoff(turn!.person)).toBe(true);
    expect(turn!.person).toContain("@S. Sujaan Singh (bot)");
    expect(turn!.person).toContain("Log the C1.5 result");
    expect(turn!.bot).toBe(reply.text);
    expect(turn!.owner).toBe(false);
    expect(turn!.turnId).toBe("t1");
  });

  it("picks the assignment that started last before the reply", () => {
    const older = node({ id: "old", text: "old brief", startedAt: 500 });
    const later = node({ id: "late", text: "after the reply", startedAt: 3_000 });
    const turn = assignmentCaptureTurn({ threadId: THREAD, botId: DHYAN, turnId: "t1", reply, assignments: [older, node({}), later], senderName });
    expect(turn!.person).toContain("Log the C1.5 result");
  });

  it("ignores rows for another thread, another bot, a room, or a root with no sender", () => {
    const rows = [
      node({ threadId: "other" }),
      node({ botId: "someone-else" }),
      node({ groupId: "room-1" }),
      node({ parentId: undefined }),
      node({ parentId: "unknown-parent" }),
    ];
    expect(assignmentCaptureTurn({ threadId: THREAD, botId: DHYAN, turnId: "t1", reply, assignments: rows, senderName })).toBeNull();
  });

  it("files nothing for an empty reply", () => {
    expect(assignmentCaptureTurn({ threadId: THREAD, botId: DHYAN, turnId: "t1", reply: { text: "  ", at: 2_000 }, assignments: [node({})], senderName })).toBeNull();
  });
});
