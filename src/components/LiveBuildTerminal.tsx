// The output of the step that is running now (build or tests), under the preview. Output only: there is no command input.
// It opens by itself when a step starts, follows the newest line, and stops following the moment the owner scrolls up.
import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Terminal } from "lucide-react";

import type { LiveBuildProjectState } from "../../shared/live-build";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

const NEAR_BOTTOM_PX = 24;

export interface ShownStep { key: string; revision: string; kind: "build" | "test"; running: boolean; log: string; command?: string }

/** The step running now, else the newest step that has output; null when nothing ever ran. */
export function stepToShow(project: LiveBuildProjectState): ShownStep | null {
  let last: ShownStep | null = null;
  for (const revision of project.revisions) {
    for (const kind of ["test", "build"] as const) {
      const step = revision[kind];
      if (step.state === "running") return { key: `${revision.id}:${kind}`, revision: revision.id, kind, running: true, log: step.log, command: step.command };
      if (!last && step.log) last = { key: `${revision.id}:${kind}`, revision: revision.id, kind, running: false, log: step.log, command: step.command };
    }
  }
  return last;
}

export function BuildTerminal({ project }: { project: LiveBuildProjectState }) {
  const shown = stepToShow(project);
  const [open, setOpen] = useState(false);
  const [seenKey, setSeenKey] = useState<string | null>(null);
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);

  // A step that starts opens the area once; closing it by hand keeps it closed until the next step starts.
  const runningKey = shown?.running ? shown.key : null;
  if (runningKey && runningKey !== seenKey) { setSeenKey(runningKey); setOpen(true); following.current = true; }

  useLayoutEffect(() => {
    const el = box.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [shown?.log, open]);

  if (!shown) return null;
  const label = shown.kind === "build" ? t("liveBuild.buildOutput") : t("liveBuild.testOutput");
  return (
    <div className="flex min-h-0 shrink-0 flex-col" data-testid="livebuild-terminal">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1.5 text-left text-[12px] font-medium text-ink">
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Terminal size={12} aria-hidden="true" />
        <span>{label}</span>
        <code className="text-ink-secondary">{shown.revision.slice(0, 7)}</code>
        {shown.running && <span className="text-warning">{t("liveBuild.step.running")}</span>}
      </button>
      {open && (
        <pre
          ref={box}
          tabIndex={0}
          aria-label={label}
          aria-live="off"
          data-testid="livebuild-terminal-output"
          onScroll={(event) => {
            const el = event.currentTarget;
            following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
          }}
          className={cn("mt-1 h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black p-2 font-mono text-[11px] leading-4 text-white/85")}
        >{shown.command ? `$ ${shown.command}\n` : ""}{shown.log || (shown.running ? t("liveBuild.terminal.waiting") : "")}</pre>
      )}
    </div>
  );
}
