// Live Build shows itself when a bot starts changing files in a project that is already open there. It reacts only to frames of
// projects the owner opened (the server sends no others), never opens a folder, and never moves the owner while they type.
import { useEffect, useRef } from "react";

import type { LiveBuildProjectState, LiveBuildStage } from "../../shared/live-build";
import { listenLiveFrames } from "@/lib/live-events";

const WRITING: ReadonlySet<LiveBuildStage> = new Set(["proposed", "writing", "saved"]);

/** True while the owner is in a text field, a select or an editable area (the composer, a search box, an IME). */
export function ownerIsTyping(doc: Document = document): boolean {
  const active = doc.activeElement as HTMLElement | null;
  if (!active) return false;
  const tag = active.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active.isContentEditable || active.getAttribute("contenteditable") === "true";
}

export const isWriting = (project: LiveBuildProjectState): boolean => project.activity.some((entry) => WRITING.has(entry.stage));

/** One burst of writing triggers one show: the next one needs a frame in which nobody was writing. Tracks each project's burst. */
export function createAutoShow(show: () => void, typing: () => boolean = ownerIsTyping) {
  const bursting = new Set<string>();
  return (project: LiveBuildProjectState): boolean => {
    if (!isWriting(project)) { bursting.delete(project.id); return false; }
    if (bursting.has(project.id)) return false;
    // Typing: nothing happens and the burst stays unclaimed, so the panel shows at the next frame once the owner has stopped.
    if (typing()) return false;
    bursting.add(project.id);
    show();
    return true;
  };
}

export function useLiveBuildAutoShow(show: () => void): void {
  const latest = useRef(show);
  useEffect(() => { latest.current = show; });
  useEffect(() => {
    const handle = createAutoShow(() => latest.current());
    return listenLiveFrames({
      onFrame: (frame) => {
        const live = frame as unknown as { kind?: string; project?: LiveBuildProjectState };
        if (live.kind === "livebuild" && live.project) handle(live.project);
      },
    });
  }, []);
}
