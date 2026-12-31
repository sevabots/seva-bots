// Live Build: several bots change one project; the person sees who changed which file, what that did to the
// running app, and which version is on screen. Wire types shared by the server and the right-hand panel.

/** Where one change stands. "proposed" only when the engine streamed a patch before writing it. */
export type LiveBuildStage = "proposed" | "writing" | "saved" | "integrated" | "building" | "running" | "tested" | "failed";

export type LiveBuildKind = "web" | "ios";

export interface LiveBuildChange {
  id: string;
  at: number;
  /** Project-relative path. */
  file: string;
  /** From the bot's own tool record; null when the file changed with no matching record ("unattributed"). */
  botId: string | null;
  botName: string | null;
  threadId: string | null;
  messageId: string | null;
  tool: string | null;
  attributed: boolean;
  /** The snapshot this change landed in; null while still only saved. */
  revision: string | null;
  /** Unified diff against the previous snapshot, secrets redacted, capped. */
  diff: string;
  added: number;
  removed: number;
  /** One plain line: what this change is. */
  summary: string;
}

export type LiveBuildStepState = "queued" | "running" | "passed" | "failed" | "superseded" | "skipped";

export interface LiveBuildStep {
  state: LiveBuildStepState;
  startedAt?: number;
  endedAt?: number;
  /** Tail of the command output, secrets redacted. */
  log: string;
  command?: string;
}

export interface LiveBuildRevision {
  /** Stable identity of the integrated snapshot (a commit in Seva Bots's own shadow history, not the project's git). */
  id: string;
  at: number;
  parent: string | null;
  changeIds: string[];
  botNames: string[];
  summary: string;
  build: LiveBuildStep;
  test: LiveBuildStep;
  /** The app launched on this revision and the viewer confirmed its content. */
  shown: boolean;
}

export interface LiveBuildActivity {
  botId: string | null;
  botName: string;
  action: string;
  file: string | null;
  stage: LiveBuildStage;
  at: number;
  revision: string | null;
  threadId: string | null;
  messageId: string | null;
}

export interface LiveBuildIos {
  udid: string;
  deviceName: string;
  runtime: string;
  scheme: string;
  bundleId: string;
  /** "ready" once the app is installed and launched on this revision. */
  state: "idle" | "building" | "installing" | "running" | "failed" | "unavailable";
  revision: string | null;
  message: string;
  /** Input works only when a local input bridge (idb) is present and answering. */
  input: "available" | "unavailable";
  inputReason?: string;
}

export interface LiveBuildProjectSummary {
  id: string;
  name: string;
  root: string;
  kind: LiveBuildKind;
}

export interface LiveBuildProjectState extends LiveBuildProjectSummary {
  /** Newest first. */
  revisions: LiveBuildRevision[];
  /** Newest first. */
  changes: LiveBuildChange[];
  activity: LiveBuildActivity[];
  /** On screen now; null before the first successful build. */
  onScreen: string | null;
  /** Built and waiting for the viewer to confirm it launched. */
  candidate: string | null;
  lastError: { revision: string; message: string; at: number } | null;
  /** Origin of the isolated preview server (web projects). */
  previewOrigin: string | null;
  ios: LiveBuildIos | null;
}

export interface LiveBuildStateFrame {
  kind: "livebuild";
  project: LiveBuildProjectState;
}

/** The ready message a preview page posts to the panel once its document has loaded on a revision. */
export interface LiveBuildPreviewMessage {
  livebuild: "ready" | "error";
  revision: string;
  message?: string;
}
