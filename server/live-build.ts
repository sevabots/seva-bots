// Live Build: one project, many bots. Watches the project folder, ties each saved file to the bot whose tool wrote it,
// integrates settled changes as snapshots in a shadow history (the project's own git is never touched), builds and
// tests each snapshot in its own folder, and serves built revisions from an isolated preview server. The revision on
// screen changes only when the viewer confirms the new build launched; a failed build leaves the last good one up.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, watch, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { StringDecoder } from "node:string_decoder";
import { extname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

import type {
  LiveBuildActivity, LiveBuildChange, LiveBuildIos, LiveBuildKind, LiveBuildProjectState, LiveBuildProjectSummary,
  LiveBuildRevision, LiveBuildStage, LiveBuildStep,
} from "../shared/live-build.ts";
import { writeFileAtomic } from "./atomic.ts";
import { redactSecretsInText } from "./redact.ts";

export const SETTLE_MS = 1_200;
export const ATTRIBUTION_WINDOW_MS = 120_000;
const MAX_CHANGES = 300;
const MAX_REVISIONS = 60;
const MAX_DIFF = 24_000;
const MAX_LOG = 12_000;
const STEP_TIMEOUT_MS = 5 * 60_000;
/** Never part of a snapshot: dependencies, build output and tool caches (Xcode's *.noindex caches, results, user state). */
const SHADOW_EXCLUDE = [
  ".git/", "node_modules/", "dist/", "build/", ".build/", ".livebuild/", "DerivedData/", "*.noindex/", "*.xcresult/", "xcuserdata/",
  "Pods/", ".swiftpm/", ".expo/", ".next/", ".turbo/", ".cache/", "coverage/", "*.dSYM/", ".DS_Store", "*.log",
];
const IGNORED = /(^|\/)(\.git|node_modules|dist|build|\.build|\.livebuild|DerivedData|[^/]+\.noindex|[^/]+\.xcresult|xcuserdata|Pods|\.swiftpm|\.expo|\.next|\.turbo|\.cache|coverage|[^/]+\.dSYM|\.DS_Store)(\/|$)|\.log$/;

/** livebuild.json in the project root. */
export interface LiveBuildConfig {
  name?: string;
  kind?: LiveBuildKind;
  /** Shell command run in the snapshot folder; its output folder is `out`. */
  build?: string;
  out?: string;
  test?: string;
  ios?: { project?: string; workspace?: string; scheme: string; bundleId: string; simulator?: string };
}

export interface ToolWrite {
  botId: string | null;
  botName: string | null;
  threadId: string;
  messageId: string;
  tool: string;
  /** Absolute paths the tool said it wrote. */
  paths: string[];
  /** A streamed patch that is not saved yet. */
  proposed?: boolean;
  ok?: boolean;
  at: number;
  /** Absolute paths already credited to a snapshot: one record credits one save of each file. */
  used?: Set<string>;
}

export interface IosRunner {
  /** Builds and launches `snapshotDir` on the project's simulator; resolves with the state to show. */
  run(project: { id: string; root: string; config: LiveBuildConfig }, snapshotDir: string, revision: string): Promise<LiveBuildIos>;
  status(projectId: string): LiveBuildIos | null;
  stop(projectId: string): void;
}

export interface LiveBuildDeps {
  dataDir: string;
  onState(state: LiveBuildProjectState): void;
  log?(line: string): void;
  now?(): number;
  settleMs?: number;
  ios?: IosRunner;
  /** Test seam: replaces the shell for build and test commands. */
  runCommand?(command: string, cwd: string, signal: AbortSignal, onOutput?: (accumulated: string) => void): Promise<{ ok: boolean; output: string }>;
}

interface Project {
  id: string;
  name: string;
  root: string;
  kind: LiveBuildKind;
  config: LiveBuildConfig;
  gitDir: string;
  buildsDir: string;
  watcher: FSWatcher | null;
  dirty: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
  integrating: Promise<void>;
  changes: LiveBuildChange[];
  revisions: LiveBuildRevision[];
  activity: Map<string, LiveBuildActivity>;
  onScreen: string | null;
  candidate: string | null;
  lastError: LiveBuildProjectState["lastError"];
  /** Newest revision whose build may still promote; older builds' results are ignored. */
  latestBuild: string | null;
  abort: AbortController | null;
  children: Set<ChildProcess>;
  restoring: boolean;
}

const fold = (text: string, max: number): string => (text.length > max ? `…${text.slice(text.length - max)}` : text);
const cap = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n… (diff cut at ${max} characters)` : text);

export function projectIdFor(root: string): string {
  return createHash("sha256").update(resolve(root)).digest("hex").slice(0, 12);
}

/** Paths a write tool's record names: Claude-style `file_path`/`path`, Codex-style arrays of `{ path }`, or patch headers. */
export function writtenPaths(input: unknown): string[] {
  const found = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && depth === 0) {
        try { visit(JSON.parse(trimmed), depth + 1); return; } catch { /* plain text */ }
      }
      for (const match of trimmed.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) found.add(match[1]!.trim());
      return;
    }
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    if (typeof value === "object") {
      const record = value as Record<string, unknown>;
      for (const key of ["file_path", "path", "filePath", "target_file", "notebook_path"]) {
        if (typeof record[key] === "string") found.add(record[key] as string);
      }
      for (const key of ["changes", "files", "edits", "patch", "input"]) if (key in record) visit(record[key], depth + 1);
    }
  };
  visit(input, 0);
  return [...found];
}

/** Files a shell command writes, as far as its own text says: `> file`, `>> file`, `tee file`, `Path("file").write_text`,
 * `open("file", "w")`, and the last argument of `cp`/`mv`. Relative paths are resolved against the command's cwd. */
export function shellWrittenPaths(command: string, cwd: string | null): string[] {
  const found = new Set<string>();
  const add = (raw: string | undefined) => {
    const path = raw?.trim().replace(/^['"]|['"]$/g, "");
    if (!path || path === "/dev/null" || path.startsWith("&") || /[$`*?,{}\[\]'"]/.test(path)) return;
    // A file name has a dot or a folder in it; words picked up from inside quoted code do not.
    if (!/[/.]/.test(path) || /^\d/.test(path)) return;
    found.add(isAbsolute(path) ? path : cwd ? resolve(cwd, path) : path);
  };
  // Heredoc bodies are file contents (code, HTML), not shell: only their opening line can redirect.
  const shell = command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, "<<$2$3");
  for (const match of shell.matchAll(/(?:^|[^<>&=\d-])>>?\s*([^\s;&|<>()]+)/g)) add(match[1]);
  for (const match of shell.matchAll(/\btee\s+(?:-a\s+)?([^\s;&|<>()]+)/g)) add(match[1]);
  for (const match of command.matchAll(/Path\(\s*\\?["']([^"'\\]+)\\?["']\s*\)(?:\.\w+\([^)]*\))*\.write_(?:text|bytes)/g)) add(match[1]);
  for (const match of command.matchAll(/\bp\s*=\s*Path\(\s*\\?["']([^"'\\]+)\\?["']\s*\)[\s\S]{0,400}?\bp\.write_(?:text|bytes)/g)) add(match[1]);
  for (const match of command.matchAll(/open\(\s*\\?["']([^"'\\]+)\\?["']\s*,\s*\\?["'][wa]/g)) add(match[1]);
  for (const match of shell.matchAll(/\b(?:cp|mv)\s+(?:-\w+\s+)*[^\s;&|]+\s+([^\s;&|<>()]+)/g)) add(match[1]);
  return [...found];
}

const WRITE_ACTIVITIES = new Set(["edit", "write", "create", "patch", "apply_patch"]);
const COMMAND_ACTIVITIES = new Set(["command", "shell", "run", "bash"]);
const WRITE_TOOLS = /^(edit|write|multiedit|multi_edit|apply_patch|create_file|write_file|str_replace|notebookedit|patch)$/i;

/** A message from the store that records a bot writing files, or null. */
export function toolWriteFrom(message: { id: string; at: number; kind?: string; tool?: unknown; ok?: unknown }, threadId: string,
  botFor: (threadId: string) => { id: string; name: string } | null): ToolWrite | null {
  if (message.kind !== "activity" || !message.tool || typeof message.tool !== "object") return null;
  const tool = message.tool as { name?: unknown; input?: unknown; ok?: unknown; step?: { activity?: unknown }; streaming?: unknown };
  const name = typeof tool.name === "string" ? tool.name : "";
  const activity = typeof tool.step?.activity === "string" ? tool.step.activity : "";
  let paths: string[];
  let label = name || activity;
  if (WRITE_ACTIVITIES.has(activity) || WRITE_TOOLS.test(name)) {
    paths = writtenPaths(tool.input);
  } else if (COMMAND_ACTIVITIES.has(activity) || /^(bash|shell|exec_command|run_command|terminal)$/i.test(name)) {
    let parsed: { command?: unknown; cmd?: unknown; cwd?: unknown; workdir?: unknown } = {};
    try { parsed = typeof tool.input === "string" ? JSON.parse(tool.input) : (tool.input as typeof parsed) ?? {}; } catch { parsed = { command: tool.input }; }
    const command = [parsed.command, parsed.cmd].map((part) => (Array.isArray(part) ? part.join(" ") : part)).find((part) => typeof part === "string") as string | undefined;
    const cwd = [parsed.cwd, parsed.workdir].find((part) => typeof part === "string") as string | undefined;
    paths = command ? shellWrittenPaths(command, cwd ?? null) : [];
    label = "shell";
  } else return null;
  if (!paths.length) return null;
  const bot = botFor(threadId);
  const okRaw = tool.ok ?? message.ok;
  return {
    botId: bot?.id ?? null, botName: bot?.name ?? null, threadId, messageId: message.id, tool: label, paths,
    ...(typeof okRaw === "boolean" ? { ok: okRaw } : {}), ...(tool.streaming === true ? { proposed: true } : {}), at: message.at,
  };
}

function countLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return { added, removed };
}

function git(gitDir: string, root: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = execFile("git", [`--git-dir=${gitDir}`, `--work-tree=${root}`, "-c", "core.quotepath=off", ...args], {
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_AUTHOR_NAME: "Seva Bots Live Build", GIT_AUTHOR_EMAIL: "live-build@localhost", GIT_COMMITTER_NAME: "Seva Bots Live Build", GIT_COMMITTER_EMAIL: "live-build@localhost" },
    }, (error, stdout, stderr) => (error ? reject(new Error(`${args[0]}: ${stderr || error.message}`)) : resolvePromise(stdout)));
    if (input !== undefined) child.stdin?.end(input);
  });
}

function defaultRun(children: Set<ChildProcess>) {
  return (command: string, cwd: string, signal: AbortSignal, onOutput?: (accumulated: string) => void): Promise<{ ok: boolean; output: string }> => new Promise((done) => {
    let output = "";
    const child = spawn("/bin/zsh", ["-lc", command], { cwd, env: { ...process.env, CI: "1", FORCE_COLOR: "0" }, detached: true, windowsHide: true });
    children.add(child);
    const kill = () => { try { process.kill(-child.pid!, "SIGTERM"); } catch { /* gone */ } };
    const timer = setTimeout(() => { output += `\n(stopped after ${STEP_TIMEOUT_MS / 60_000} minutes)`; kill(); }, STEP_TIMEOUT_MS);
    signal.addEventListener("abort", kill, { once: true });
    const decoder = new StringDecoder("utf8");
    const take = (chunk: Buffer) => {
      output += decoder.write(chunk);
      if (output.length > MAX_LOG * 2) {
        // Cut at a line start, so a secret that straddles the cut is dropped whole instead of leaving its tail behind.
        const tail = output.slice(output.length - MAX_LOG * 2);
        const newline = tail.indexOf("\n");
        output = `…${newline >= 0 ? tail.slice(newline + 1) : tail}`;
      }
      onOutput?.(output);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("close", (code) => {
      clearTimeout(timer);
      children.delete(child);
      done({ ok: code === 0 && !signal.aborted, output });
    });
    child.on("error", (error) => { output += `\n${error.message}`; });
  });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};

/** Posted to the panel once the page has loaded, and on an uncaught error: the panel promotes only on "ready". */
export function readyScript(revision: string): string {
  const rev = JSON.stringify(revision);
  return `<script>(function(){var r=${rev},bad=false;function send(k,m){try{parent.postMessage({livebuild:k,revision:r,message:m},"*")}catch(e){}}`
    + `addEventListener("error",function(e){bad=true;send("error",String(e.message||e.error||"error"))});`
    + `addEventListener("unhandledrejection",function(e){bad=true;send("error",String(e.reason&&e.reason.message||e.reason))});`
    + `addEventListener("load",function(){setTimeout(function(){if(!bad)send("ready")},300)})})();</script>`;
}

export function createLiveBuild(deps: LiveBuildDeps) {
  const now = deps.now ?? Date.now;
  const settleMs = deps.settleMs ?? SETTLE_MS;
  const home = join(deps.dataDir, "live-build");
  const listPath = join(home, "projects.json");
  const projects = new Map<string, Project>();
  /** Recent write records by absolute path, newest last. */
  const writes: ToolWrite[] = [];
  let preview: { server: Server; origin: string } | null = null;
  let previewStarting: Promise<string> | null = null;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingState = new Set<string>();

  const log = (line: string) => deps.log?.(`live build: ${line}`);

  function readConfig(root: string): LiveBuildConfig {
    try {
      return JSON.parse(readFileSync(join(root, "livebuild.json"), "utf8")) as LiveBuildConfig;
    } catch {
      return {};
    }
  }

  function reloadConfig(project: Project) {
    const prevKind = project.kind;
    const config = readConfig(project.root);
    project.config = config;
    project.name = config.name || project.root.split(sep).at(-1) || project.id;
    project.kind = config.kind ?? (config.ios ? "ios" : "web");
    if (prevKind === "ios" && project.kind !== "ios") deps.ios?.stop(project.id);
  }

  function summary(project: Project): LiveBuildProjectSummary {
    return { id: project.id, name: project.name, root: project.root, kind: project.kind };
  }

  function state(project: Project): LiveBuildProjectState {
    return {
      ...summary(project),
      revisions: project.revisions.slice(0, MAX_REVISIONS),
      changes: project.changes.slice(0, MAX_CHANGES),
      activity: [...project.activity.values()].sort((a, b) => b.at - a.at),
      onScreen: project.onScreen,
      candidate: project.candidate,
      lastError: project.lastError,
      previewOrigin: preview?.origin ?? null,
      ios: deps.ios?.status(project.id) ?? null,
    };
  }

  function emit(project: Project) {
    pendingState.add(project.id);
    if (stateTimer) return;
    stateTimer = setTimeout(() => {
      stateTimer = null;
      for (const id of pendingState) {
        const current = projects.get(id);
        if (current) deps.onState(state(current));
      }
      pendingState.clear();
      for (const id of projects.keys()) persist(projects.get(id)!);
    }, 150);
    stateTimer.unref?.();
  }

  function persist(project: Project) {
    try {
      writeFileAtomic(join(home, project.id, "state.json"), JSON.stringify({
        changes: project.changes.slice(0, MAX_CHANGES), revisions: project.revisions.slice(0, MAX_REVISIONS),
        onScreen: project.onScreen, lastError: project.lastError,
      }), { mode: 0o600 });
    } catch (error) {
      log(`could not save ${project.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function saveList() {
    mkdirSync(home, { recursive: true });
    writeFileAtomic(listPath, JSON.stringify([...projects.values()].map((project) => ({ root: project.root }))), { mode: 0o600 });
  }

  function setActivity(project: Project, entry: Omit<LiveBuildActivity, "at"> & { at?: number }) {
    const key = entry.botId ?? `unattributed:${entry.botName}`;
    project.activity.set(key, { ...entry, at: entry.at ?? now() });
  }

  function botsOf(project: Project, revision: LiveBuildRevision): Array<{ botId: string | null; botName: string; threadId: string | null; messageId: string | null }> {
    const seen = new Map<string, { botId: string | null; botName: string; threadId: string | null; messageId: string | null }>();
    for (const change of project.changes) {
      if (change.revision !== revision.id) continue;
      const name = change.botName ?? "Unattributed change";
      if (!seen.has(name)) seen.set(name, { botId: change.botId, botName: name, threadId: change.threadId, messageId: change.messageId });
    }
    return [...seen.values()];
  }

  function stageAll(project: Project, revision: LiveBuildRevision, stage: LiveBuildStage, action: string) {
    for (const bot of botsOf(project, revision)) {
      const current = project.activity.get(bot.botId ?? `unattributed:${bot.botName}`);
      // A bot already writing its next change keeps that line.
      if (current && current.revision !== revision.id && current.at > revision.at && (current.stage === "writing" || current.stage === "saved")) continue;
      setActivity(project, { ...bot, action, file: current?.file ?? null, stage, revision: revision.id });
    }
  }

  async function ensureShadow(project: Project) {
    const fresh = !existsSync(join(project.gitDir, "HEAD"));
    if (fresh) {
      mkdirSync(project.gitDir, { recursive: true });
      await git(project.gitDir, project.root, ["init", "-q"]);
    }
    // Rewritten every time, so a shadow made by an older version also leaves caches out.
    mkdirSync(join(project.gitDir, "info"), { recursive: true });
    writeFileAtomic(join(project.gitDir, "info", "exclude"), `${SHADOW_EXCLUDE.join("\n")}\n`);
    // A shadow whose first commit never landed (an earlier attempt failed) still needs its starting point.
    if (!fresh && await hasHead(project)) return;
    await addAll(project);
    await git(project.gitDir, project.root, ["commit", "-q", "--allow-empty", "-m", "Live Build starting point"]);
  }

  async function hasHead(project: Project): Promise<boolean> {
    try {
      await git(project.gitDir, project.root, ["rev-parse", "--verify", "-q", "HEAD"]);
      return true;
    } catch {
      return false;
    }
  }

  /** Stages the project; a file that cannot be read right now (a cache being rewritten) is skipped, not fatal. */
  async function addAll(project: Project) {
    try {
      await git(project.gitDir, project.root, ["add", "-A", "--ignore-errors"]);
    } catch (error) {
      log(`${project.name}: some files could not be read and were left out: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`);
    }
  }

  function attribution(project: Project, file: string, claim = false): ToolWrite | null {
    const absolute = join(project.root, file);
    const cutoff = now() - ATTRIBUTION_WINDOW_MS;
    for (let i = writes.length - 1; i >= 0; i--) {
      const write = writes[i]!;
      if (write.at < cutoff) break;
      if (write.ok === false || write.proposed || write.used?.has(absolute)) continue;
      if (write.paths.some((path) => resolve(project.root, path) === absolute)) {
        if (claim) (write.used ??= new Set()).add(absolute);
        return write;
      }
    }
    return null;
  }

  /** Commits what changed since the last snapshot as one revision, ties each file to its writer, and starts its build. */
  async function integrate(project: Project) {
    project.dirty.clear();
    await ensureShadow(project);
    await addAll(project);
    const status = (await git(project.gitDir, project.root, ["diff", "--cached", "--name-only"])).split("\n").map((line) => line.trim()).filter(Boolean);
    if (!status.length) return;
    reloadConfig(project);
    const parent = (await git(project.gitDir, project.root, ["rev-parse", "--short=10", "HEAD"])).trim();
    const changes: LiveBuildChange[] = [];
    for (const file of status) {
      const write = attribution(project, file, true);
      const diff = cap(redactSecretsInText(await git(project.gitDir, project.root, ["diff", "--cached", "--no-color", "--", file])), MAX_DIFF);
      const { added, removed } = countLines(diff);
      const who = write?.botName ?? "Unattributed change";
      changes.push({
        id: randomUUID(), at: now(), file, botId: write?.botId ?? null, botName: write?.botName ?? null, threadId: write?.threadId ?? null,
        messageId: write?.messageId ?? null, tool: write?.tool ?? null, attributed: Boolean(write), revision: null, diff, added, removed,
        summary: `${who} changed ${file} (+${added} −${removed})`,
      });
    }
    const names = [...new Set(changes.map((change) => change.botName ?? "Unattributed change"))];
    const message = `${names.join(", ")}: ${status.slice(0, 6).join(", ")}${status.length > 6 ? ` and ${status.length - 6} more` : ""}`;
    await git(project.gitDir, project.root, ["commit", "-q", "-m", message]);
    const id = (await git(project.gitDir, project.root, ["rev-parse", "--short=10", "HEAD"])).trim();
    for (const change of changes) change.revision = id;
    project.changes.unshift(...changes.reverse());
    project.changes.splice(MAX_CHANGES);
    const revision: LiveBuildRevision = {
      id, at: now(), parent, changeIds: changes.map((change) => change.id), botNames: names, summary: message,
      build: { state: "queued", log: "" }, test: { state: "queued", log: "" }, shown: false,
    };
    project.revisions.unshift(revision);
    project.revisions.splice(MAX_REVISIONS);
    for (const change of changes) {
      setActivity(project, {
        botId: change.botId, botName: change.botName ?? "Unattributed change", action: `integrated ${change.file} into ${id}`,
        file: change.file, stage: "integrated", revision: id, threadId: change.threadId, messageId: change.messageId,
      });
    }
    log(`${project.name}: revision ${id} (${message})`);
    emit(project);
    void buildRevision(project, revision);
  }

  function scheduleIntegrate(project: Project) {
    if (project.timer) clearTimeout(project.timer);
    project.timer = setTimeout(() => {
      project.timer = null;
      project.integrating = project.integrating.then(() => integrate(project)).catch((error) => {
        log(`${project.name}: could not integrate: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, settleMs);
    project.timer.unref?.();
  }

  /** Copy-on-write clone where the file system has one (APFS `cp -c`, Linux `--reflink=auto`): instant and no extra disk until a file
   * changes. Anywhere else a plain recursive copy. Symbolic links are copied as links, never followed. */
  async function copyModules(from: string, to: string): Promise<void> {
    const attempts = process.platform === "darwin" ? [["-cR"], ["-R"]] : process.platform === "linux" ? [["-R", "--reflink=auto"], ["-R"]] : [["-R"]];
    for (const flags of attempts) {
      const done = await new Promise<boolean>((finish) => {
        rmSync(to, { recursive: true, force: true });
        execFile("cp", [...flags, from, to], { windowsHide: true }, (error) => finish(!error));
      });
      if (done) return;
    }
    throw new Error("could not copy node_modules into the build folder");
  }

  async function snapshotDir(project: Project, revision: string): Promise<string> {
    const dir = join(project.buildsDir, revision);
    const src = join(dir, "src");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(src, { recursive: true });
    const archive = await new Promise<Buffer>((done, reject) => {
      execFile("git", [`--git-dir=${project.gitDir}`, "archive", "--format=tar", revision], { encoding: "buffer", maxBuffer: 512 * 1024 * 1024, windowsHide: true },
        (error, stdout) => (error ? reject(error) : done(stdout)));
    });
    await new Promise<void>((done, reject) => {
      const tar = spawn("tar", ["-x", "-C", src], { windowsHide: true });
      tar.on("close", (code) => (code === 0 ? done() : reject(new Error(`tar exited ${code}`))));
      tar.on("error", reject);
      tar.stdin.end(archive);
    });
    // Dependencies are not part of the snapshot. The build gets its own copy of the project's installed ones, so a script that writes
    // into node_modules (a cache, a patch) never reaches the person's folder.
    const modules = join(project.root, "node_modules");
    if (existsSync(modules)) await copyModules(modules, join(src, "node_modules"));
    return src;
  }

  /** `live` is the step object on the revision: its log grows while the command runs (redacted over the whole text, so a secret
   * split across two chunks is still caught), and the panel gets each new state through the usual throttled emit. */
  async function step(project: Project, command: string | undefined, cwd: string, signal: AbortSignal, live?: LiveBuildStep): Promise<LiveBuildStep> {
    if (!command) return { state: "skipped", log: "" };
    const startedAt = now();
    const run = deps.runCommand ?? defaultRun(project.children);
    const result = await run(command, cwd, signal, (accumulated) => {
      if (!live || live.state !== "running") return;
      live.log = fold(redactSecretsInText(accumulated), MAX_LOG);
      emit(project);
    });
    return { state: result.ok ? "passed" : "failed", startedAt, endedAt: now(), log: fold(redactSecretsInText(result.output), MAX_LOG), command };
  }

  async function buildRevision(project: Project, revision: LiveBuildRevision) {
    reloadConfig(project);
    project.latestBuild = revision.id;
    project.abort?.abort();
    const abort = new AbortController();
    project.abort = abort;
    // A newer snapshot supersedes any older candidate that has not launched yet.
    if (project.candidate && project.candidate !== revision.id) project.candidate = null;
    revision.build = { state: "running", startedAt: now(), log: "", ...(project.config.build ? { command: project.config.build } : {}) };
    stageAll(project, revision, "building", `building ${revision.id}`);
    emit(project);
    let src: string;
    try {
      src = await snapshotDir(project, revision.id);
    } catch (error) {
      revision.build = { state: "failed", startedAt: revision.build.startedAt, endedAt: now(), log: String(error) };
      return fail(project, revision, `could not copy the snapshot: ${error instanceof Error ? error.message : String(error)}`);
    }
    const build = await step(project, project.config.build, src, abort.signal, revision.build);
    if (project.latestBuild !== revision.id || abort.signal.aborted) {
      revision.build = { ...build, state: "superseded" };
      revision.test = { state: "superseded", log: "" };
      emit(project);
      return;
    }
    revision.build = build;
    if (build.state === "failed") return fail(project, revision, firstErrorLine(build.log) || "the build failed");
    if (project.kind === "web") {
      const out = join(src, project.config.out ?? "dist");
      if (!existsSync(join(out, "index.html"))) {
        revision.build = { ...build, state: "failed", log: `${build.log}\nNo ${project.config.out ?? "dist"}/index.html after the build.` };
        return fail(project, revision, `the build made no ${project.config.out ?? "dist"}/index.html`);
      }
      await ensurePreview();
      project.candidate = revision.id;
      stageAll(project, revision, "running", `launching ${revision.id} in the preview`);
    } else if (project.kind === "ios" && deps.ios) {
      const ios = await deps.ios.run({ id: project.id, root: project.root, config: project.config }, src, revision.id);
      if (project.latestBuild !== revision.id) return emit(project);
      if (ios.state !== "running") {
        revision.build = { ...build, state: "failed", log: `${build.log}\n${ios.message}` };
        return fail(project, revision, ios.message);
      }
      project.candidate = revision.id;
      stageAll(project, revision, "running", `running ${revision.id} on ${ios.deviceName}`);
    }
    emit(project);
    revision.test = { state: "running", startedAt: now(), log: "" };
    emit(project);
    const test = await step(project, project.config.test, src, abort.signal, revision.test);
    if (project.latestBuild !== revision.id) return emit(project);
    revision.test = test;
    if (test.state === "passed") stageAll(project, revision, "tested", `tests passed on ${revision.id}`);
    else if (test.state === "failed") {
      project.lastError = { revision: revision.id, message: `tests failed on ${revision.id}: ${firstErrorLine(test.log)}`, at: now() };
      stageAll(project, revision, "failed", `tests failed on ${revision.id}`);
    }
    // A native app is on screen as soon as it launched on the simulator; a web page waits for the viewer's "ready".
    if (project.kind === "ios" && project.candidate === revision.id) promote(project.id, revision.id);
    emit(project);
  }

  function fail(project: Project, revision: LiveBuildRevision, message: string) {
    revision.test = { state: "skipped", log: "" };
    if (project.candidate === revision.id) project.candidate = null;
    project.lastError = { revision: revision.id, message, at: now() };
    stageAll(project, revision, "failed", `build failed on ${revision.id}`);
    log(`${project.name}: ${revision.id} failed: ${message}`);
    emit(project);
  }

  function firstErrorLine(text: string): string {
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
    return (lines.find((line) => /error|failed|cannot|not found|exception/i.test(line)) ?? lines.at(-1) ?? "").slice(0, 300);
  }

  /** The viewer confirmed the candidate launched: it is on screen now. Late or stale confirmations change nothing. */
  function promote(projectId: string, revisionId: string): boolean {
    const project = projects.get(projectId);
    if (!project || project.candidate !== revisionId) return false;
    project.onScreen = revisionId;
    project.candidate = null;
    const revision = project.revisions.find((one) => one.id === revisionId);
    if (revision) revision.shown = true;
    if (project.lastError && project.revisions.findIndex((one) => one.id === project.lastError!.revision) > project.revisions.findIndex((one) => one.id === revisionId)) {
      project.lastError = null;
    }
    emit(project);
    return true;
  }

  /** The candidate's page threw or never said it was ready: it stays off screen and the last good revision stays up. */
  function reject(projectId: string, revisionId: string, message: string): boolean {
    const project = projects.get(projectId);
    if (!project || project.candidate !== revisionId) return false;
    const revision = project.revisions.find((one) => one.id === revisionId);
    project.candidate = null;
    project.lastError = { revision: revisionId, message: `the app on ${revisionId} did not start: ${message}`, at: now() };
    if (revision) stageAll(project, revision, "failed", `${revisionId} did not start in the preview`);
    emit(project);
    return true;
  }

  function ensurePreview(): Promise<string> {
    if (preview) return Promise.resolve(preview.origin);
    if (previewStarting) return previewStarting;
    previewStarting = new Promise<string>((done, failStart) => {
      const server = createServer((req, res) => {
        void servePreview(req.url ?? "/", res).catch(() => { res.statusCode = 500; res.end(); });
      });
      server.on("error", failStart);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        preview = { server, origin: `http://127.0.0.1:${port}` };
        log(`preview server on ${preview.origin}`);
        done(preview.origin);
      });
    });
    return previewStarting;
  }

  /** /p/<project>/<revision>/<path>: a built revision's files, never the source tree or anything outside its output. */
  async function servePreview(url: string, res: import("node:http").ServerResponse) {
    const path = decodeURIComponent(url.split("?")[0]!);
    const match = /^\/p\/([0-9a-f]{12})\/([0-9a-f]{7,40})(\/.*)?$/.exec(path);
    const project = match ? projects.get(match[1]!) : undefined;
    if (!match || !project) { res.statusCode = 404; res.end("Not found"); return; }
    const out = resolve(project.buildsDir, match[2]!, "src", project.config.out ?? "dist");
    const wanted = normalize(match[3] && match[3] !== "/" ? match[3] : "/index.html");
    const file = resolve(out, `.${wanted}`);
    if (file !== out && !file.startsWith(out + sep)) { res.statusCode = 403; res.end(); return; }
    let target = file;
    try { if (statSync(target).isDirectory()) target = join(target, "index.html"); } catch { res.statusCode = 404; res.end("Not found"); return; }
    const body = await readFile(target).catch(() => null);
    if (!body) { res.statusCode = 404; res.end("Not found"); return; }
    const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // The preview is someone's work in progress: no access to Seva Bots's own origin, cookies or desktop APIs.
    res.setHeader("Referrer-Policy", "no-referrer");
    if (type.startsWith("text/html")) {
      const html = body.toString("utf8");
      const script = readyScript(match[2]!);
      res.end(html.includes("<head>") ? html.replace("<head>", `<head>${script}`) : `${script}${html}`);
      return;
    }
    res.end(body);
  }

  function watchProject(project: Project) {
    try {
      project.watcher = watch(project.root, { recursive: true }, (_event, name) => {
        if (!name || project.restoring) return;
        const file = String(name).split(sep).join("/");
        if (IGNORED.test(file) || file === "livebuild.json~") return;
        project.dirty.add(file);
        const write = attribution(project, file);
        setActivity(project, {
          botId: write?.botId ?? null, botName: write?.botName ?? "Unattributed change", action: `saved ${file}`, file, stage: "saved",
          revision: null, threadId: write?.threadId ?? null, messageId: write?.messageId ?? null,
        });
        emit(project);
        scheduleIntegrate(project);
      });
    } catch (error) {
      log(`${project.name}: could not watch ${project.root}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function load(root: string): Project {
    const absolute = resolve(root);
    const id = projectIdFor(absolute);
    const existing = projects.get(id);
    if (existing) return existing;
    if (!existsSync(absolute) || !statSync(absolute).isDirectory()) throw new Error(`not a folder: ${absolute}`);
    const config = readConfig(absolute);
    const dir = join(home, id);
    mkdirSync(dir, { recursive: true });
    const project: Project = {
      id, root: absolute, config, name: config.name || absolute.split(sep).at(-1) || id, kind: config.kind ?? (config.ios ? "ios" : "web"),
      gitDir: join(dir, "shadow.git"), buildsDir: join(dir, "builds"), watcher: null, dirty: new Set(), timer: null,
      integrating: Promise.resolve(), changes: [], revisions: [], activity: new Map(), onScreen: null, candidate: null, lastError: null,
      latestBuild: null, abort: null, children: new Set(), restoring: false,
    };
    try {
      const saved = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as Partial<LiveBuildProjectState>;
      project.changes = saved.changes ?? [];
      project.revisions = (saved.revisions ?? []).map((revision) => (
        revision.build.state === "running" || revision.build.state === "queued" ? { ...revision, build: { ...revision.build, state: "superseded" as const }, test: { ...revision.test, state: "superseded" as const } } : revision
      ));
      project.onScreen = saved.onScreen ?? null;
      project.lastError = saved.lastError ?? null;
    } catch { /* new project */ }
    // A built revision that never reached the screen before the app closed launches again (its output is still on disk).
    const newest = project.revisions[0];
    if (newest && newest.build.state === "passed" && !newest.shown && newest.id !== project.onScreen && project.kind === "web"
      && existsSync(join(project.buildsDir, newest.id, "src", project.config.out ?? "dist", "index.html"))) {
      project.candidate = newest.id;
    }
    projects.set(id, project);
    watchProject(project);
    return project;
  }

  // Restore the projects that were open last time.
  try {
    for (const entry of JSON.parse(readFileSync(listPath, "utf8")) as Array<{ root: string }>) {
      try { load(entry.root); } catch (error) { log(`skipped ${entry.root}: ${error instanceof Error ? error.message : String(error)}`); }
    }
  } catch { /* none yet */ }
  if ([...projects.values()].some((project) => project.kind === "web" && project.onScreen)) void ensurePreview();
  // The phone app that was on screen when Seva Bots closed starts again on its simulator from the same snapshot.
  for (const project of projects.values()) if (project.kind === "ios" && project.onScreen) void relaunchIos(project, project.onScreen);

  async function relaunchIos(project: Project, revision: string) {
    const src = join(project.buildsDir, revision, "src");
    if (!deps.ios || !existsSync(src)) return;
    const ios = await deps.ios.run({ id: project.id, root: project.root, config: project.config }, src, revision);
    if (project.onScreen !== revision) return;
    if (ios.state === "running" && project.lastError?.revision === revision) project.lastError = null;
    emit(project);
  }

  return {
    async open(root: string): Promise<LiveBuildProjectState> {
      if (!isAbsolute(root)) throw new Error("give the project's full folder path");
      const project = load(root);
      reloadConfig(project);
      saveList();
      await ensureShadow(project);
      if (project.kind === "web") await ensurePreview();
      // A project opened with no revision yet gets its starting point built, so the preview has something to show.
      if (!project.revisions.length) {
        const head = (await git(project.gitDir, project.root, ["rev-parse", "--short=10", "HEAD"])).trim();
        const revision: LiveBuildRevision = { id: head, at: now(), parent: null, changeIds: [], botNames: [], summary: "Starting point", build: { state: "queued", log: "" }, test: { state: "queued", log: "" }, shown: false };
        project.revisions.unshift(revision);
        void buildRevision(project, revision);
      }
      emit(project);
      return state(project);
    },
    close(projectId: string): boolean {
      const project = projects.get(projectId);
      if (!project) return false;
      project.watcher?.close();
      if (project.timer) clearTimeout(project.timer);
      project.abort?.abort();
      for (const child of project.children) { try { process.kill(-child.pid!, "SIGTERM"); } catch { /* gone */ } }
      deps.ios?.stop(projectId);
      projects.delete(projectId);
      saveList();
      return true;
    },
    list(): LiveBuildProjectSummary[] {
      return [...projects.values()].map(summary);
    },
    state(projectId: string): LiveBuildProjectState | null {
      const project = projects.get(projectId);
      return project ? state(project) : null;
    },
    /** Every message the store records: write tools are kept for attribution and shown as "writing" right away. */
    noteToolWrite(write: ToolWrite) {
      const same = writes.find((one) => one.messageId === write.messageId && one.threadId === write.threadId);
      if (same) {
        same.paths = [...new Set([...same.paths, ...write.paths])];
        if (write.ok !== undefined) same.ok = write.ok;
        if (!write.proposed) delete same.proposed;
        write = same;
      } else writes.push(write);
      if (writes.length > 2_000) writes.splice(0, writes.length - 2_000);
      for (const project of projects.values()) {
        const inside = write.paths.map((path) => relative(project.root, resolve(project.root, path))).filter((rel) => rel && !rel.startsWith("..") && !isAbsolute(rel));
        if (!inside.length) continue;
        const stage: LiveBuildStage = write.ok === false ? "failed" : write.proposed ? "proposed" : "writing";
        setActivity(project, {
          botId: write.botId, botName: write.botName ?? "A bot", action: write.ok === false ? `could not write ${inside[0]}` : `${write.proposed ? "proposing" : "writing"} ${inside[0]}`,
          file: inside[0]!, stage, revision: null, threadId: write.threadId, messageId: write.messageId, at: write.at,
        });
        emit(project);
      }
    },
    promote,
    reject,
    /** Re-run the build of a revision (after fixing the machine, not the code). */
    rebuild(projectId: string, revisionId: string): boolean {
      const project = projects.get(projectId);
      const revision = project?.revisions.find((one) => one.id === revisionId);
      if (!project || !revision) return false;
      // The error from this revision's earlier attempt no longer describes it; the new attempt reports its own.
      if (project.lastError?.revision === revision.id) project.lastError = null;
      void buildRevision(project, revision);
      return true;
    },
    /** Restores project files to an earlier snapshot as a new revision, preserving full history and rebuilding the preview. */
    async restore(projectId: string, revisionId: string): Promise<
      | { ok: true; revision: string; project: LiveBuildProjectState }
      | { ok: false; status: number; error: string }
    > {
      const project = projects.get(projectId);
      if (!project) return { ok: false, status: 404, error: "No open Live Build project has that id." };
      const target = project.revisions.find((one) => one.id === revisionId);
      if (!target) return { ok: false, status: 404, error: "No revision in this project has that id." };
      if (project.timer) { clearTimeout(project.timer); project.timer = null; }
      let result: { ok: true; revision: string; project: LiveBuildProjectState } | { ok: false; status: number; error: string } = {
        ok: false, status: 500, error: "restore did not run",
      };
      const runRestore = async () => {
        project.restoring = true;
        project.dirty.clear();
        try {
          await ensureShadow(project);
          await addAll(project);
          const currentFiles = (await git(project.gitDir, project.root, ["ls-files", "-z"])).split("\0").filter(Boolean);
          const targetFiles = new Set((await git(project.gitDir, project.root, ["ls-tree", "-r", "--name-only", "-z", target.id])).split("\0").filter(Boolean));
          for (const file of currentFiles) {
            if (!targetFiles.has(file)) rmSync(join(project.root, file), { force: true });
          }
          if (targetFiles.size > 0) {
            await git(project.gitDir, project.root, ["checkout", target.id, "--", "."]);
          }
          reloadConfig(project);
          await addAll(project);
          const status = (await git(project.gitDir, project.root, ["diff", "--cached", "--name-only"])).split("\n").map((line) => line.trim()).filter(Boolean);
          if (!status.length) {
            if (project.lastError) project.lastError = null;
            if (project.onScreen !== target.id) void buildRevision(project, target);
            emit(project);
            result = { ok: true, revision: target.id, project: state(project) };
            return;
          }
          const parent = (await git(project.gitDir, project.root, ["rev-parse", "--short=10", "HEAD"])).trim();
          const shortTarget = target.id.slice(0, 7);
          const changes: LiveBuildChange[] = [];
          for (const file of status) {
            const diff = cap(redactSecretsInText(await git(project.gitDir, project.root, ["diff", "--cached", "--no-color", "--", file])), MAX_DIFF);
            const { added, removed } = countLines(diff);
            changes.push({
              id: randomUUID(), at: now(), file, botId: null, botName: "Owner", threadId: null,
              messageId: null, tool: "restore", attributed: true, revision: null, diff, added, removed,
              summary: `Restored ${file} to ${shortTarget} (+${added} −${removed})`,
            });
          }
          const message = `Restored to ${shortTarget}`;
          await git(project.gitDir, project.root, ["commit", "-q", "-m", message]);
          const id = (await git(project.gitDir, project.root, ["rev-parse", "--short=10", "HEAD"])).trim();
          for (const change of changes) change.revision = id;
          project.changes.unshift(...changes.reverse());
          project.changes.splice(MAX_CHANGES);
          const revision: LiveBuildRevision = {
            id, at: now(), parent, changeIds: changes.map((change) => change.id), botNames: ["Owner"], summary: message,
            build: { state: "queued", log: "" }, test: { state: "queued", log: "" }, shown: false,
          };
          project.revisions.unshift(revision);
          project.revisions.splice(MAX_REVISIONS);
          project.lastError = null;
          setActivity(project, {
            botId: null, botName: "Owner", action: `restored to ${shortTarget}`,
            file: status[0] ?? null, stage: "integrated", revision: id, threadId: null, messageId: null,
          });
          log(`${project.name}: restored to ${target.id} as revision ${id}`);
          emit(project);
          void buildRevision(project, revision);
          result = { ok: true, revision: id, project: state(project) };
        } catch (error) {
          result = { ok: false, status: 500, error: error instanceof Error ? error.message : String(error) };
        } finally {
          project.dirty.clear();
          if (project.timer) { clearTimeout(project.timer); project.timer = null; }
          project.restoring = false;
        }
      };
      project.integrating = project.integrating.then(runRestore, runRestore);
      await project.integrating;
      return result;
    },
    previewOrigin: () => preview?.origin ?? null,
    /** Waits for pending snapshots (tests). */
    async settled(projectId: string) {
      const project = projects.get(projectId);
      if (!project) return;
      if (project.timer) { clearTimeout(project.timer); project.timer = null; project.integrating = project.integrating.then(() => integrate(project)); }
      await project.integrating;
    },
    stop() {
      for (const id of [...projects.keys()]) {
        const project = projects.get(id)!;
        project.watcher?.close();
        if (project.timer) clearTimeout(project.timer);
        project.abort?.abort();
        for (const child of project.children) { try { process.kill(-child.pid!, "SIGTERM"); } catch { /* gone */ } }
        deps.ios?.stop(id);
      }
      if (stateTimer) clearTimeout(stateTimer);
      preview?.server.close();
      preview = null;
    },
  };
}

export type LiveBuild = ReturnType<typeof createLiveBuild>;
