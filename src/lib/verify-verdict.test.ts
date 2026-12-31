import { describe, expect, it } from "vitest";
import { isCheckCommand, runSteps, runVerdict, showRun } from "./verify-steps";
import type { Message } from "@/state/store";

let seq = 0;
const run = (command: string, ok?: boolean): Message =>
  ({ id: `c${++seq}`, at: seq, role: "bot", kind: "activity", tool: { name: "Bash", summary: command, ...(ok === undefined ? {} : { ok }) } });
const ask = (body: string): Message => ({ id: `u${++seq}`, at: seq, role: "user", kind: "text", text: body });

describe("isCheckCommand", () => {
  it.each([
    "pnpm test",
    "npm run test",
    "pnpm run typecheck",
    "yarn lint",
    "bun test:unit",
    "npx vitest run src/lib",
    "pytest -q tests/test_api.py",
    "python3 -m pytest tests",
    "python -m unittest discover",
    "cargo test --all",
    "go test ./...",
    "cd app && pnpm exec tsc --noEmit",
    "uv run ruff check src",
    "FOO=1 timeout 60 pnpm test",
  ])("counts %s as a check", (command) => {
    expect(isCheckCommand(command)).toBe(true);
  });

  it.each([
    "rm tests/old_test.py",
    "cp test.txt out.txt",
    "test -f package.json",
    "pnpm install",
    "cargo build",
    "go run main.go",
    "python3 scripts/make_test_data.py",
    "git commit -m 'add tests'",
    "mkdir tests",
  ])("does not count %s as a check", (command) => {
    expect(isCheckCommand(command)).toBe(false);
  });
});

describe("runVerdict", () => {
  it("is verified only when the latest check passed", () => {
    const steps = runSteps([ask("fix it"), run("pnpm test", false), run("sed -i '' s/a/b/ x.ts", true), run("pnpm test", true)]);
    expect(runVerdict(steps)).toBe("verified");
  });

  it("is failed when the latest check failed, even after earlier passes", () => {
    const steps = runSteps([ask("fix it"), run("pnpm test", true), run("touch x", true), run("pnpm test", false)]);
    expect(runVerdict(steps)).toBe("failed");
  });

  it("is 'not checked' when work finished but nothing tested it", () => {
    const steps = runSteps([ask("make the page"), run("touch index.html", true), run("cp a.css b.css", true)]);
    expect(runVerdict(steps)).toBe("claimed");
  });

  it("is failed when nothing was checked and the last step failed", () => {
    const steps = runSteps([ask("deploy"), run("touch x", true), run("rsync -a out/ host:/srv", false)]);
    expect(runVerdict(steps)).toBe("failed");
  });

  it("is running while any step is live, whatever came before", () => {
    const messages = [ask("go"), run("pnpm test", true), run("pnpm build")];
    expect(runVerdict(runSteps(messages, new Set([messages[2].id])))).toBe("running");
  });

  it("is no result when no step reported back", () => {
    expect(runVerdict(runSteps([ask("go"), run("touch x"), run("touch y")]))).toBe("noResult");
    expect(runVerdict([])).toBe("noResult");
  });

  it("ignores dry runs as evidence", () => {
    const steps = runSteps([ask("go"), run("touch x", true), run("pnpm test --dry-run", true)]);
    expect(runVerdict(steps)).toBe("claimed");
  });

  it("only reads steps after the latest ask", () => {
    const steps = runSteps([ask("first"), run("pnpm test", true), ask("second"), run("touch x", true)]);
    expect(runVerdict(steps)).toBe("claimed");
  });
});

describe("showRun", () => {
  it("shows the card for a single check so its verdict is visible", () => {
    expect(showRun(runSteps([ask("test"), run("pnpm test", true)]))).toBe(true);
    expect(showRun(runSteps([ask("touch"), run("touch x", true)]))).toBe(false);
  });
});
