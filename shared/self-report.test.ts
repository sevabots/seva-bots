import { describe, expect, it } from "vitest";
import * as selfReportWire from "./self-report.ts";
import type { SelfReport } from "./self-report.ts";

describe("shared/self-report wire contract", () => {
  it("loads cleanly and round-trips a SelfReport payload", () => {
    expect(selfReportWire).toBeTypeOf("object");
    const report: SelfReport = {
      checks: [
        { id: "engines", title: "AI engines", status: "ok", lines: ["Codex: ready."] },
        { id: "disk", title: "Disk space", status: "problem", lines: ["0.5 GB free of 256 GB where the data folder is."], instruction: "Free some space." },
        { id: "voice", title: "Voice", status: "failed", lines: ["The check itself failed."] },
      ],
      skipped: ["places"],
    };
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });
});
