// Live Build in the right-hand monitor pane: the running app of a project several bots are building, who is doing what,
// and every saved change with its diff, revision, build and tests. The app on screen changes only when the new build
// has launched and said it is ready; a broken build leaves the last good one up, with both revisions named.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, ExternalLink, FileCode2, Hammer, Maximize2, Minimize2, Play, RefreshCw, RotateCcw, ScrollText, Smartphone, Square, X } from "lucide-react";

import type { LiveBuildChange, LiveBuildProjectState, LiveBuildProjectSummary, LiveBuildRevision, LiveBuildStage, LiveBuildStepState } from "../../shared/live-build";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { listenLiveFrames } from "@/lib/live-events";
import { api } from "@/state/api";
import { serverFetch } from "@/lib/relay-server";
import { Select } from "./Select";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { openBotThread } from "@/state/thread-navigation";
import { BuildTerminal } from "./LiveBuildTerminal";

const SELECTED = "omb-livebuild-project";
const READY_TIMEOUT_MS = 20_000;
const short = (id: string | null | undefined) => (id ? id.slice(0, 7) : "");

function readSelected(): string | null {
  try { return localStorage.getItem(SELECTED); } catch { return null; }
}
function writeSelected(id: string | null) {
  try { if (id) localStorage.setItem(SELECTED, id); else localStorage.removeItem(SELECTED); } catch { /* private window */ }
}

const STAGE_CLASS: Record<LiveBuildStage, string> = {
  proposed: "bg-inset text-ink-secondary",
  writing: "bg-accent/15 text-accent",
  saved: "bg-accent/15 text-accent",
  integrated: "bg-control text-ink",
  building: "bg-warning/15 text-warning",
  running: "bg-success/15 text-success",
  tested: "bg-success/20 text-success",
  failed: "bg-danger/15 text-danger",
};

const STEP_CLASS: Record<LiveBuildStepState, string> = {
  queued: "text-ink-secondary", running: "text-warning", passed: "text-success", failed: "text-danger", superseded: "text-ink-tertiary", skipped: "text-ink-tertiary",
};

function stepLabel(state: LiveBuildStepState): string {
  return t(`liveBuild.step.${state}` as never);
}

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="max-h-72 overflow-auto rounded-md bg-inset p-2 font-mono text-[11px] leading-4" data-testid="livebuild-diff">
      {diff.split("\n").map((line, index) => (
        <div key={index} className={cn(
          line.startsWith("+") && !line.startsWith("+++") && "bg-success/10 text-success",
          line.startsWith("-") && !line.startsWith("---") && "bg-danger/10 text-danger",
          line.startsWith("@@") && "text-accent",
        )}>{line || " "}</div>
      ))}
    </pre>
  );
}

/** The live phone screen: taps, swipes and text go to the same simulator; input outside the device picture is dropped.
 * Keeps the last good frame on screen across rebuilds/failures instead of dropping to a black box, and shows a clear
 * non-black recovery state when no working frame exists yet. */
function IosSurface({ project, onRetry, onUndo }: {
  project: LiveBuildProjectState;
  onRetry?: () => void;
  onUndo?: () => void;
}) {
  const ios = project.ios!;
  const [src, setSrc] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const down = useRef<{ x: number; y: number } | null>(null);
  const lastUrl = useRef<string | null>(null);

  // Revoke the retained frame URL only when switching project/simulator or unmounting, never on a failed rebuild.
  useEffect(() => () => {
    if (lastUrl.current) { URL.revokeObjectURL(lastUrl.current); lastUrl.current = null; }
    setSrc(null);
  }, [project.id, ios.udid]);

  const shouldPullFrames = ios.state === "running" || (Boolean(project.onScreen) && Boolean(ios.udid));
  useEffect(() => {
    if (!shouldPullFrames) return;
    let alive = true;
    const pull = async () => {
      while (alive) {
        try {
          const res = await serverFetch(`/api/live-build/${project.id}/ios/frame?t=${Date.now()}`);
          if (res.ok) {
            const next = URL.createObjectURL(await res.blob());
            if (!alive) { URL.revokeObjectURL(next); break; }
            if (lastUrl.current) URL.revokeObjectURL(lastUrl.current);
            lastUrl.current = next;
            setSrc(next);
            // If we only needed the last-good frame while a newer build failed/is building, stop tight polling once we have it.
            if (ios.state !== "running") break;
          }
        } catch { /* reconnects on the next pull */ }
        if (ios.state !== "running") break;
        await new Promise((done) => setTimeout(done, 120));
      }
    };
    void pull();
    return () => { alive = false; };
  }, [project.id, ios.state, ios.udid, shouldPullFrames]);

  /** Where a pointer falls on the device picture (object-contain letterboxing removed), as 0..1, or null outside it. */
  const point = (event: ReactPointerEvent<HTMLImageElement>): { x: number; y: number } | null => {
    const el = img.current;
    if (!el || !el.naturalWidth) return null;
    const box = el.getBoundingClientRect();
    const scale = Math.min(box.width / el.naturalWidth, box.height / el.naturalHeight);
    const w = el.naturalWidth * scale, h = el.naturalHeight * scale;
    const left = box.left + (box.width - w) / 2, top = box.top + (box.height - h) / 2;
    const x = (event.clientX - left) / w, y = (event.clientY - top) / h;
    return x < 0 || x > 1 || y < 0 || y > 1 ? null : { x, y };
  };

  const send = async (body: Record<string, unknown>) => {
    try {
      await api(`/api/live-build/${project.id}/ios/input`, { method: "POST", body: JSON.stringify(body) });
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  const canInput = ios.input === "available" && ios.state === "running";
  const failedState = ios.state === "failed" || ios.state === "unavailable";
  const failureDetail = ios.message || project.lastError?.message || t("liveBuild.ios.notRunning");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-2 text-[11px] text-ink-secondary">
        <Smartphone size={12} aria-hidden="true" />
        <span data-testid="livebuild-ios-target">{ios.deviceName ? t("liveBuild.ios.target", { device: ios.deviceName, runtime: ios.runtime, app: ios.bundleId }) : ios.message}</span>
        {!canInput && ios.state === "running" && <span className="rounded bg-inset px-1.5 py-0.5">{t("liveBuild.ios.viewOnly")}</span>}
      </div>
      <div
        data-testid="livebuild-ios-stage"
        className={cn(
          "relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl",
          src ? "bg-black" : failedState ? "border border-danger/30 bg-card" : "bg-card",
        )}
      >
        {src ? (
          <>
            <img
              ref={img}
              src={src}
              alt={t("liveBuild.ios.screenAlt", { device: ios.deviceName })}
              draggable={false}
              className={cn("h-full w-full select-none object-contain", canInput && "cursor-pointer", failedState && "opacity-90")}
              data-testid="livebuild-ios-screen"
              onPointerDown={(event) => { if (canInput) down.current = point(event); }}
              onPointerUp={(event) => {
                const from = down.current;
                down.current = null;
                const to = point(event);
                if (!canInput || !from || !to) return;
                const moved = Math.hypot(to.x - from.x, to.y - from.y);
                void send(moved < 0.02 ? { type: "tap", x: from.x, y: from.y } : { type: "swipe", x: from.x, y: from.y, x2: to.x, y2: to.y });
              }}
            />
            {ios.state !== "running" && (
              <div
                data-testid="livebuild-ios-status"
                className={cn(
                  "absolute inset-x-2 bottom-2 flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] shadow-sm backdrop-blur-sm",
                  failedState ? "border-danger/40 bg-card/95 text-danger" : "border-border/60 bg-card/90 text-ink",
                )}
              >
                <span className="min-w-0 flex-1 truncate">
                  {failedState && project.onScreen
                    ? t("liveBuild.ios.showingLastGood", { revision: short(project.onScreen) })
                    : ios.message || t("liveBuild.ios.notRunning")}
                </span>
                {failedState && onRetry && (
                  <button type="button" onClick={onRetry} className="flex shrink-0 items-center gap-1 rounded bg-control px-1.5 py-0.5 text-ink hover:bg-raised" data-testid="livebuild-ios-retry">
                    <RefreshCw size={11} aria-hidden="true" />{t("liveBuild.ios.retry")}
                  </button>
                )}
              </div>
            )}
          </>
        ) : failedState ? (
          <div className="flex max-w-sm flex-col items-center gap-2 px-6 py-4 text-center" data-testid="livebuild-ios-failed">
            <AlertTriangle size={20} className="text-danger" aria-hidden="true" />
            <div className="text-[13px] font-medium text-ink">
              {ios.state === "unavailable" ? t("liveBuild.ios.unavailableTitle") : t("liveBuild.ios.failedTitle")}
            </div>
            <p className="max-h-24 overflow-auto break-words text-[12px] text-danger">{failureDetail}</p>
            <p className="text-[11px] text-ink-secondary">{t("liveBuild.ios.failedHint")}</p>
            {(onRetry || onUndo) && (
              <div className="mt-1 flex flex-wrap justify-center gap-2">
                {ios.state === "failed" && onRetry && (
                  <button type="button" onClick={onRetry} className="flex items-center gap-1 rounded-md bg-control px-2.5 py-1 text-[12px] text-ink hover:bg-raised" data-testid="livebuild-ios-retry">
                    <RefreshCw size={12} aria-hidden="true" />{t("liveBuild.ios.retry")}
                  </button>
                )}
                {onUndo && (
                  <button type="button" onClick={onUndo} className="flex items-center gap-1 rounded-md bg-control px-2.5 py-1 text-[12px] text-accent hover:bg-raised" data-testid="livebuild-ios-undo">
                    <RotateCcw size={12} aria-hidden="true" />{t("liveBuild.undo")}
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="px-6 text-center text-[12px] text-ink-secondary">{ios.state === "running" ? t("liveBuild.ios.waitingFrame") : ios.message || t("liveBuild.ios.notRunning")}</div>
        )}
      </div>
      {canInput && (
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (text) { void send({ type: "text", text }); setText(""); } }}>
          <input value={text} onChange={(event) => setText(event.target.value)} placeholder={t("liveBuild.ios.typePlaceholder")} aria-label={t("liveBuild.ios.typePlaceholder")} className="min-w-0 flex-1 rounded-md bg-inset px-2 py-1 text-[12px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/60" data-testid="livebuild-ios-text" />
          <button type="submit" className="rounded-md bg-control px-2 py-1 text-[12px] text-ink hover:bg-raised">{t("liveBuild.ios.send")}</button>
        </form>
      )}
      {!canInput && ios.inputReason && <p className="text-[11px] text-ink-secondary">{ios.inputReason}</p>}
      {problem && <p role="alert" className="text-[11px] text-danger">{problem}</p>}
    </div>
  );
}

/** Web preview: the revision on screen, and the candidate loading out of sight until it says it is ready. */
function WebSurface({ project }: { project: LiveBuildProjectState }) {
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const decided = useRef(new Set<string>());

  useEffect(() => {
    const candidate = project.candidate;
    if (!candidate || decided.current.has(candidate)) return;
    const timer = setTimeout(() => {
      decided.current.add(candidate);
      void api(`/api/live-build/${project.id}/reject`, { method: "POST", body: JSON.stringify({ revision: candidate, message: t("liveBuild.noReady") }) }).catch(() => {});
    }, READY_TIMEOUT_MS);
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { livebuild?: string; revision?: string; message?: string } | null;
      if (!data || typeof data !== "object" || data.revision !== candidate || decided.current.has(candidate)) return;
      if (event.source !== frames.current.get(candidate)?.contentWindow) return;
      decided.current.add(candidate);
      clearTimeout(timer);
      const path = data.livebuild === "ready" ? "promote" : "reject";
      void api(`/api/live-build/${project.id}/${path}`, { method: "POST", body: JSON.stringify({ revision: candidate, message: data.message ?? "" }) }).catch(() => {});
    };
    window.addEventListener("message", onMessage);
    return () => { clearTimeout(timer); window.removeEventListener("message", onMessage); };
  }, [project.id, project.candidate]);

  const shown = [project.onScreen, project.candidate].filter((id): id is string => Boolean(id));
  if (!project.previewOrigin || !shown.length) {
    return <div className="flex flex-1 items-center justify-center rounded-xl bg-card px-6 text-center text-[12px] text-ink-secondary">{project.lastError ? t("liveBuild.noSuccessYet") : t("liveBuild.firstBuild")}</div>;
  }
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl bg-white">
      {shown.map((revision) => (
        <iframe
          key={revision}
          ref={(el) => { if (el) frames.current.set(revision, el); else frames.current.delete(revision); }}
          src={`${project.previewOrigin}/p/${project.id}/${revision}/`}
          title={t("liveBuild.previewTitle", { revision: short(revision) })}
          sandbox="allow-scripts allow-same-origin allow-forms"
          allow="autoplay"
          referrerPolicy="no-referrer"
          data-testid={revision === project.onScreen ? "livebuild-preview" : "livebuild-candidate"}
          className={cn("absolute inset-0 h-full w-full border-0", revision === project.onScreen ? "visible" : "invisible")}
        />
      ))}
    </div>
  );
}

function RevisionRow({ revision, changes, open, onToggle, onOpenChat, onOpenInspector, focusChange, canRestore, restoring, onRestore }: {
  revision: LiveBuildRevision; changes: LiveBuildChange[]; open: boolean; onToggle(): void;
  onOpenChat(change: LiveBuildChange): void; onOpenInspector(change: LiveBuildChange): void; focusChange: string | null;
  canRestore: boolean; restoring: boolean; onRestore(revisionId: string): void;
}) {
  const [diffOpen, setDiffOpen] = useState<string | null>(focusChange);
  const [logOpen, setLogOpen] = useState<"build" | "test" | null>(null);
  useEffect(() => { if (focusChange) setDiffOpen(focusChange); }, [focusChange]);
  return (
    <li className="rounded-lg bg-card" data-testid="livebuild-revision">
      <div className="flex items-center gap-1 pr-1.5">
        <button type="button" onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[12px]" aria-expanded={open}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <code className="text-ink">{short(revision.id)}</code>
          <span className="min-w-0 flex-1 truncate text-ink-secondary">{revision.botNames.join(", ") || t("liveBuild.startingPoint")}</span>
          <span className={STEP_CLASS[revision.build.state]}>{t("liveBuild.buildLabel")}: {stepLabel(revision.build.state)}</span>
          {revision.test.state !== "skipped" && <span className={STEP_CLASS[revision.test.state]}>{t("liveBuild.testLabel")}: {stepLabel(revision.test.state)}</span>}
          {revision.shown && <span className="rounded bg-success/15 px-1 text-success">{t("liveBuild.shown")}</span>}
        </button>
        {canRestore && (
          <button type="button" disabled={restoring} onClick={() => onRestore(revision.id)} className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-control disabled:opacity-50" data-testid="livebuild-restore">
            <RotateCcw size={11} aria-hidden="true" />{restoring ? t("liveBuild.restoring") : t("liveBuild.restore")}
          </button>
        )}
      </div>
      {open && (
        <div className="space-y-2 px-2 pb-2">
          {changes.length === 0 && <p className="text-[11px] text-ink-secondary">{t("liveBuild.noFileChanges")}</p>}
          {changes.map((change) => (
            <div key={change.id} className="rounded-md bg-inset/60 p-1.5" data-testid="livebuild-change">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className={cn("font-medium", change.attributed ? "text-ink" : "text-warning")}>{change.botName ?? t("liveBuild.unattributed")}</span>
                <FileCode2 size={11} className="text-ink-secondary" aria-hidden="true" />
                <code className="text-ink">{change.file}</code>
                <span className="text-success">+{change.added}</span>
                <span className="text-danger">−{change.removed}</span>
                <span className="flex-1" />
                <button type="button" className="rounded px-1 text-accent hover:bg-control" onClick={() => setDiffOpen(diffOpen === change.id ? null : change.id)}>{diffOpen === change.id ? t("liveBuild.hideDiff") : t("liveBuild.showDiff")}</button>
                {change.threadId && <button type="button" className="rounded px-1 text-accent hover:bg-control" onClick={() => onOpenChat(change)}>{t("liveBuild.openChat")}</button>}
                {change.threadId && <button type="button" className="rounded px-1 text-accent hover:bg-control" onClick={() => onOpenInspector(change)}>{t("liveBuild.openInspector")}</button>}
              </div>
              {diffOpen === change.id && <div className="mt-1.5"><DiffView diff={change.diff} /></div>}
            </div>
          ))}
          <div className="flex gap-2 text-[11px]">
            {revision.build.log && <button type="button" className="flex items-center gap-1 text-accent" onClick={() => setLogOpen(logOpen === "build" ? null : "build")}><ScrollText size={11} />{t("liveBuild.buildOutput")}</button>}
            {revision.test.log && <button type="button" className="flex items-center gap-1 text-accent" onClick={() => setLogOpen(logOpen === "test" ? null : "test")}><ScrollText size={11} />{t("liveBuild.testOutput")}</button>}
          </div>
          {logOpen && <pre className="max-h-56 overflow-auto rounded-md bg-inset p-2 font-mono text-[11px] text-ink-secondary" data-testid="livebuild-log">{(logOpen === "build" ? revision.build : revision.test).log}</pre>}
        </div>
      )}
    </li>
  );
}

export function LiveBuildPanel() {
  const stateBots = useStoreSelector((s) => s.bots), dispatch = useStoreDispatch();
  const [projects, setProjects] = useState<LiveBuildProjectSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(readSelected);
  const [project, setProject] = useState<LiveBuildProjectState | null>(null);
  const [root, setRoot] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [botFilter, setBotFilter] = useState<string>("");
  const [changesOpen, setChangesOpen] = useState(false);
  const [openRevision, setOpenRevision] = useState<string | null>(null);
  const [focusChange, setFocusChange] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);

  const refresh = useCallback(async (id: string | null) => {
    try {
      const { projects: list } = await api<{ projects: LiveBuildProjectSummary[] }>("/api/live-build");
      setProjects(list);
      const pick = id && list.some((one) => one.id === id) ? id : list[0]?.id ?? null;
      if (pick !== id) { setSelected(pick); writeSelected(pick); }
      if (!pick) { setProject(null); return; }
      const { project: current } = await api<{ project: LiveBuildProjectState }>(`/api/live-build/${pick}`);
      setProject(current);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  }, []);

  useEffect(() => { void refresh(selected); }, [refresh, selected]);

  // Live: each project frame replaces the snapshot; after a gap in the stream the whole state is fetched again.
  useEffect(() => listenLiveFrames({
    onFrame: (frame) => {
      const live = frame as unknown as { kind?: string; project?: LiveBuildProjectState };
      if (live.kind !== "livebuild" || !live.project) return;
      if (live.project.id === selected) setProject(live.project);
      setProjects((list) => (list.some((one) => one.id === live.project!.id) ? list : [...list, { id: live.project!.id, name: live.project!.name, root: live.project!.root, kind: live.project!.kind }]));
    },
    onMissedFrames: () => { void refresh(selected); },
  }), [selected, refresh]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const openProject = async () => {
    setError(null);
    try {
      const { project: opened } = await api<{ project: LiveBuildProjectState }>("/api/live-build/projects", { method: "POST", body: JSON.stringify({ root: root.trim() }) });
      setSelected(opened.id);
      writeSelected(opened.id);
      setProject(opened);
      setRoot("");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  const stopProject = async () => {
    if (!project) return;
    await api(`/api/live-build/${project.id}`, { method: "DELETE" }).catch(() => {});
    setProject(null);
    setSelected(null);
    writeSelected(null);
    void refresh(null);
  };

  const restoreRevision = async (revisionId: string) => {
    if (!project || restoring) return;
    setError(null);
    setRestoring(revisionId);
    try {
      const res = await api<{ project?: LiveBuildProjectState }>(`/api/live-build/${project.id}/restore`, { method: "POST", body: JSON.stringify({ revision: revisionId }) });
      if (res.project) setProject(res.project);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setRestoring(null);
    }
  };

  const retryBuild = async (revisionId: string) => {
    if (!project) return;
    setError(null);
    try {
      await api(`/api/live-build/${project.id}/rebuild`, { method: "POST", body: JSON.stringify({ revision: revisionId }) });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  const botFor = (botId: string | null) => (botId ? stateBots.find((bot) => bot.id === botId) : undefined);
  const openChat = (change: LiveBuildChange) => {
    const bot = botFor(change.botId);
    if (bot && change.threadId) openBotThread(dispatch, bot, change.threadId, true);
  };
  const openInspector = (change: LiveBuildChange) => {
    openChat(change);
    dispatch({ type: "toggleInspector", open: true });
  };

  const bots = useMemo(() => [...new Set((project?.changes ?? []).map((change) => change.botName ?? t("liveBuild.unattributed")))], [project?.changes]);
  const visibleChanges = (revision: LiveBuildRevision) => (project?.changes ?? []).filter((change) => change.revision === revision.id
    && (!botFilter || (change.botName ?? t("liveBuild.unattributed")) === botFilter));
  const revisions = (project?.revisions ?? []).filter((revision) => !botFilter || visibleChanges(revision).length > 0);

  const focusBot = (name: string, revision: string | null) => {
    setBotFilter(name);
    setChangesOpen(true);
    const change = project?.changes.find((one) => (one.botName ?? t("liveBuild.unattributed")) === name && (!revision || one.revision === revision));
    if (change?.revision) { setOpenRevision(change.revision); setFocusChange(change.id); }
  };

  const failed = project?.lastError;
  const onScreenLabel = project?.onScreen ? short(project.onScreen) : null;
  const latestId = project?.revisions[0]?.id ?? null;
  const undoTarget = project
    ? (failed && project.onScreen && project.onScreen !== latestId ? project.onScreen : project.revisions[1]?.id ?? null)
    : null;

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-2", expanded && "fixed inset-0 z-50 bg-app p-4")} data-testid="livebuild-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Hammer size={14} className="text-ink-secondary" aria-hidden="true" />
        {projects.length > 0 ? (
          <Select value={selected ?? ""} onChange={(event) => { setSelected(event.target.value); writeSelected(event.target.value); }} aria-label={t("liveBuild.project")} size="sm" className="max-w-[45%]">
            {projects.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
          </Select>
        ) : <span className="text-[12px] text-ink-secondary">{t("liveBuild.noProject")}</span>}
        {project && <span className="rounded bg-inset px-1.5 py-0.5 text-[11px] text-ink-secondary">{project.kind === "ios" ? t("liveBuild.kind.ios") : t("liveBuild.kind.web")}</span>}
        <span className="flex-1" />
        {project && (
          <span className="text-[11px] text-ink-secondary" data-testid="livebuild-onscreen">
            {onScreenLabel ? t("liveBuild.onScreen", { revision: onScreenLabel }) : t("liveBuild.nothingOnScreen")}
            {project.candidate && ` · ${t("liveBuild.launching", { revision: short(project.candidate) })}`}
          </span>
        )}
        {project && undoTarget && (
          <button type="button" disabled={Boolean(restoring)} onClick={() => void restoreRevision(undoTarget)} className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-accent hover:bg-control disabled:opacity-50" title={t("liveBuild.undoTitle", { revision: short(undoTarget) })} data-testid="livebuild-undo">
            <RotateCcw size={12} aria-hidden="true" />{restoring === undoTarget ? t("liveBuild.restoring") : t("liveBuild.undo")}
          </button>
        )}
        <button type="button" onClick={() => setExpanded(!expanded)} className="rounded p-1 text-ink-secondary hover:bg-control" title={expanded ? t("liveBuild.collapse") : t("liveBuild.expand")} aria-label={expanded ? t("liveBuild.collapse") : t("liveBuild.expand")}>
          {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
        {project && (
          <button type="button" onClick={() => void stopProject()} className="rounded p-1 text-ink-secondary hover:bg-control" title={t("liveBuild.stop")} aria-label={t("liveBuild.stop")}><Square size={13} /></button>
        )}
      </div>

      <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (root.trim()) void openProject(); }}>
        <input value={root} onChange={(event) => setRoot(event.target.value)} placeholder={t("liveBuild.rootPlaceholder")} aria-label={t("liveBuild.rootPlaceholder")} className="min-w-0 flex-1 rounded-md bg-inset px-2 py-1 text-[12px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/60" />
        <button type="submit" disabled={!root.trim()} className="flex items-center gap-1 rounded-md bg-control px-2 py-1 text-[12px] text-ink hover:bg-raised disabled:opacity-50"><Play size={12} />{t("liveBuild.open")}</button>
      </form>

      {error && <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-2 py-1.5 text-[12px] text-danger"><span className="flex-1">{error}</span><button type="button" onClick={() => setError(null)} aria-label={t("liveBuild.dismiss")}><X size={12} /></button></div>}

      {project && failed && (
        <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-2 py-1.5 text-[12px] text-danger" data-testid="livebuild-error">
          {onScreenLabel
            ? t("liveBuild.failedKeep", { failed: short(failed.revision), message: failed.message, shown: onScreenLabel })
            : t("liveBuild.failedNone", { failed: short(failed.revision), message: failed.message })}
        </div>
      )}

      {project && (project.kind === "ios" && project.ios ? (
        <IosSurface
          project={project}
          onRetry={(() => {
            const rev = project.ios?.revision ?? project.lastError?.revision ?? latestId;
            return rev ? () => void retryBuild(rev) : undefined;
          })()}
          onUndo={undoTarget ? () => void restoreRevision(undoTarget) : undefined}
        />
      ) : <WebSurface project={project} />)}

      {project && <BuildTerminal project={project} />}

      {project && project.activity.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto pb-0.5" role="list" aria-label={t("liveBuild.activity")} data-testid="livebuild-activity">
          {project.activity.slice(0, 8).map((entry) => (
            <button key={`${entry.botId ?? entry.botName}`} type="button" role="listitem" onClick={() => focusBot(entry.botName, entry.revision)} className="flex shrink-0 flex-col items-start rounded-lg bg-card px-2 py-1 text-left text-[11px] hover:bg-control">
              <span className="flex items-center gap-1.5">
                <span className="font-medium text-ink">{entry.botName}</span>
                <span className={cn("rounded px-1", STAGE_CLASS[entry.stage])}>{t(`liveBuild.stage.${entry.stage}` as never)}</span>
              </span>
              <span className="max-w-56 truncate text-ink-secondary">{entry.action}</span>
            </button>
          ))}
        </div>
      )}

      {project && (
        <div className={cn("flex min-h-0 flex-col", changesOpen && "max-h-[45%]")}>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setChangesOpen(!changesOpen)} className="flex items-center gap-1 text-[12px] font-medium text-ink" aria-expanded={changesOpen} data-testid="livebuild-changes-toggle">
              {changesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{t("liveBuild.changes", { count: project.changes.length })}
            </button>
            <span className="flex-1" />
            <Select value={botFilter} onChange={(event) => setBotFilter(event.target.value)} aria-label={t("liveBuild.filter")} size="sm">
              <option value="">{t("liveBuild.allBots")}</option>
              {bots.map((name) => <option key={name} value={name}>{name}</option>)}
            </Select>
          </div>
          {changesOpen && (
            <ul className="mt-1.5 min-h-0 space-y-1 overflow-y-auto">
              {revisions.map((revision) => (
                <RevisionRow key={revision.id} revision={revision} changes={visibleChanges(revision)} open={openRevision === revision.id}
                  onToggle={() => setOpenRevision(openRevision === revision.id ? null : revision.id)} onOpenChat={openChat} onOpenInspector={openInspector}
                  focusChange={openRevision === revision.id ? focusChange : null}
                  canRestore={revision.id !== latestId} restoring={restoring === revision.id} onRestore={(id) => void restoreRevision(id)} />
              ))}
            </ul>
          )}
        </div>
      )}

      {project?.kind === "web" && project.previewOrigin && project.onScreen && (
        <a href={`${project.previewOrigin}/p/${project.id}/${project.onScreen}/`} target="_blank" rel="noreferrer" className="flex items-center gap-1 self-start text-[11px] text-accent">
          <ExternalLink size={11} />{t("liveBuild.openWindow")}
        </a>
      )}
    </div>
  );
}
