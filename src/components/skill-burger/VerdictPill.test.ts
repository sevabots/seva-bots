import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/i18n";
import type { RunStep } from "@/lib/verify-steps";
import { VerdictPill } from "./SkillBurger";

const step = (id: string, command: string, status: RunStep["status"], check = false): RunStep =>
  ({ id, label: command.split(" ")[0]!, command, status, dryRun: false, verified: false, ...(check ? { check } : {}) });

const render = (steps: RunStep[]) => renderToStaticMarkup(createElement(VerdictPill, { steps }));

describe("VerdictPill", () => {
  it("says Verified only when the latest check passed", () => {
    const markup = render([step("a", "touch x", "passed"), step("b", "pnpm test", "passed", true)]);
    expect(markup).toContain('data-verdict="verified"');
    expect(markup).toContain(`>${t("chat.verify.verdict.verified")}<`);
    expect(markup).toContain(`title="${t("chat.verify.verdictHelp.verified")}"`);
  });

  it("says Not checked when work finished with no check", () => {
    const markup = render([step("a", "touch x", "passed"), step("b", "cp a b", "passed")]);
    expect(markup).toContain('data-verdict="claimed"');
    expect(markup).toContain(`>${t("chat.verify.verdict.claimed")}<`);
  });

  it("keeps Running while a step is live", () => {
    const markup = render([step("a", "pnpm test", "running", true)]);
    expect(markup).toContain('data-verdict="running"');
    expect(markup).toContain(`>${t("chat.verify.verdict.running")}<`);
  });
});
