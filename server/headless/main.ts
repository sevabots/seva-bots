import { HEADLESS_USAGE } from "../cli-usage.ts";
import { EXIT, HeadlessError, MUTATING_VERBS, parseCommand } from "./args.ts";
import { inBotShell } from "./bot-shell.ts";
import { explain, loadMcp, openClient, type ClientDeps, type HeadlessClient } from "./client.ts";
import { doctor, edit, interrupt, list, messages, newBot, newChannel, send, setModel } from "./commands.ts";
import { completionVerb } from "./completion.ts";
import { connectVerb } from "./connect.ts";
import type { VerbContext, VerbOutcome } from "./context.ts";
import { engineVerb } from "./engine.ts";
import { eventsVerb } from "./events.ts";
import { exportVerb } from "./export.ts";
import { helpOn, helpView } from "./help.ts";
import { Output, processIo, type HeadlessIo } from "./output.ts";
import { runVerb, waitVerb } from "./run.ts";
import { botsVerb, computersVerb, statusVerb, stopVerb, threadsVerb } from "./fleet.ts";
import { loginVerb, logoutVerb, serversVerb, useVerb, whoamiVerb } from "./login.ts";
import { askOnTerminal, openInBrowser, terminalPresent } from "./prompt.ts";
import { SavedServers, type SecurityRunner } from "./saved-servers.ts";
import { teamApplyVerb, teamExportVerb } from "./team-apply.ts";
import type { tryBot } from "./platform-try.ts";
import { platformVerb } from "./platform.ts";
import { tokenVerb } from "./token.ts";

const T = "TARGET is a bot or room by name or id (or --bot, --channel), or a conversation by --thread ID; --task ID picks one of its conversations.";

/** Each verb's help, in plain words. `sevabots help VERB` or `VERB --help`. */
export const VERB_HELP: Record<string, string> = {
  doctor: `sevabots doctor [--wait DURATION]
  Check the server answers, is new enough, says who you are to it, and has an engine ready.
  --wait 2m keeps checking until it is ready. Exit 0 ready, 1 no engine, 5 unreachable or too old.
sevabots doctor --bot ID [--thread ID]
  Check the selected engine and tool settings without starting a turn. Exit 1 for a missing or unavailable
  engine or incompatible tool selection. MCP connections are not tested. Needs full access.
sevabots doctor --host [--data-dir DIR] [--port 8899] [--domain HOST]
  Check this Linux machine can run the server and the bots' sandbox: the system, Docker or Podman, user
  namespaces, seccomp, cgroup v2, free disk, size, ports and the clock. Each problem says its fix.
  Exit 0 ready (warnings allowed), 7 something is missing. On macOS and Windows it says it is for Linux.
sevabots doctor --data [--fix] [--recover CHOICE] [--data-dir DIR]
  Check this computer's data folder without the server: the data format, the folder's lease, folders, bots.json and
  groups.json, saves that did not finish, engine-run records, messages.db, the thread rows (registry.db), private files'
  modes and config.json.
  --fix applies the repairs that cannot lose data, only while no server uses the folder; whatever a repair changes is
  copied to DIR/doctor-backups/<time>/ first. Anything else is reported with what to do.
  --recover CHOICE (registry-keep-rows, registry-put-back, registry-restore-copy, registry-before-rows, registry-take-inline) applies one
  choice for a start that stopped on its conversations database, and nothing else; the server's last log line names
  the ones that can work. What it replaces is moved aside in the folder, never deleted.
  Exit 0 fine (after --fix: fine now), 8 a problem is left.`,
  login: `sevabots login [SERVER] [--scope chat] [--name NAME]
  Sign this terminal in, once. On this computer Seva Bots shows a card with a short code: check it matches the one printed
  here and press Allow. For a Cloud or a server elsewhere (sevabots login https://maus.example.com) your browser opens
  the same card. The sign-in lasts 30 days and renews while you use it; it is kept in the macOS Keychain (elsewhere in a
  file only you can read) and never printed. --scope chat signs in for chat only. Every command then uses this server.
  Inside a bot's own shell it refuses: there the command acts as that bot.`,
  logout: "sevabots logout [NAME]\n  Sign out of the current server (or NAME): its session ends there and is removed here.",
  whoami: "sevabots whoami\n  Which server the commands go to, and who you are to it.",
  use: "sevabots use NAME\n  Send every command to another saved server (sevabots servers lists them).",
  servers: "sevabots servers\n  The servers you signed in to; * marks the one commands go to.",
  status: `sevabots status [--watch]
  Every bot at a glance: working, waiting on you, waiting on teammates, paused, failed or idle, with its computer and team.
  --watch keeps it up to date, with what each bot is doing right now, until Ctrl-C (it needs a terminal).`,
  bots: `sevabots bots [list]                    your bots and what each is doing
sevabots bots get BOT
sevabots bots delete (BOT… | --team NAME | --all) [--dry-run] [--yes]
sevabots bots pause | resume (BOT… | --team NAME | --all) [--dry-run]
sevabots bots stop (BOT… | --team NAME | --all) [--dry-run] [--yes]
  delete prints the bots it would delete and asks first; --yes skips the question (a script must pass it),
  --dry-run only prints the list. Pausing stops their work and lasts across restarts until resume; --team pauses
  the team itself, so bots added to it later are paused too. stop stops their work now and pauses nothing.`,
  "bots list": "sevabots bots list\n  Your bots and what each is doing (the same as sevabots bots).",
  "bots get": "sevabots bots get BOT\n  One bot: its team, state, computer, model, approvals and conversations.",
  "bots delete": "sevabots bots delete (BOT… | --team NAME | --all) [--dry-run] [--yes]\n  Delete bots with their conversations. It prints the list and asks first; Seva Bots itself and a busy bot are refused.",
  "bots pause": "sevabots bots pause (BOT… | --team NAME | --all) [--dry-run]\n  Pause bots: their work stops and nothing new starts, across restarts, until bots resume.",
  "bots resume": "sevabots bots resume (BOT… | --team NAME | --all) [--dry-run]\n  Resume paused bots.",
  "bots stop": "sevabots bots stop (BOT… | --team NAME | --all) [--dry-run] [--yes]\n  The same as sevabots stop.",
  stop: `sevabots stop (BOT… | --team NAME | --all) [--dry-run] [--yes]
  Stop the work these bots are doing now: every conversation, routine run and hand-off. Nothing is paused, so a new
  message or routine starts them again. --all prints the bots working now and asks first.`,
  threads: `sevabots threads list BOT
sevabots threads archive|unarchive BOT THREAD…          hide conversations from the list, or bring them back
sevabots threads clear BOT [--dry-run] [--yes]          delete every conversation (the bot keeps one new, empty one)
sevabots threads delete BOT THREAD… [--dry-run] [--yes]
  A conversation that is working is kept: stop it first.`,
  "threads list": "sevabots threads list BOT\n  A bot's conversations; * marks the one it has open.",
  "threads clear": "sevabots threads clear BOT [--dry-run] [--yes]\n  Delete all of a bot's conversations; it keeps one new, empty one. Prints the list and asks first.",
  "threads delete": "sevabots threads delete BOT THREAD… [--dry-run] [--yes]\n  Delete some of a bot's conversations, by id (threads list shows them). Prints the list and asks first.",
  "threads archive": "sevabots threads archive BOT THREAD…\n  Archive some of a bot's conversations, by id (threads list shows them); threads unarchive brings them back.",
  "threads unarchive": "sevabots threads unarchive BOT THREAD…\n  Bring archived conversations back, by id (threads list marks them archived).",
  computers: `sevabots computers list                 where each bot works, and its cloud computer's state
sevabots computers start BOT            create or wake a bot's cloud computer (the bot must be set to Cloud computer)
sevabots computers sleep BOT            put it to sleep; it wakes when the bot needs it`,
  "computers list": "sevabots computers list\n  Where each bot works, and its cloud computer's state.",
  "computers start": "sevabots computers start BOT [--dry-run]\n  Create or wake a bot's cloud computer, and wait until it is ready.",
  "computers sleep": "sevabots computers sleep BOT [--dry-run]\n  Put a bot's cloud computer to sleep.",
  channels: "sevabots channels\n  Your rooms (group chats) and who is in them.",
  models: "sevabots models [ENGINE]\n  The engines and whether each is ready. With ENGINE, the names of its models, as INSTANCE/MODEL.",
  messages: `sevabots messages TARGET [--limit 30]\n  The latest messages of a conversation (at most 200).
  ${T}`,
  send: `sevabots send TARGET (TEXT | --text TEXT | --message-file FILE | -) [--task new|current|ID] [--title T] [--send-id ID] [--dry-run]
  Send one message and return at once. It goes to the conversation the bot or room has open (--task current,
  the default), to a new one (--task new, titled by --title or the message's first line), or to --task ID.
  It says which conversation it went to. The same --send-id never sends twice.
  ${T}`,
  "send-channel": "sevabots send-channel --channel ID (TEXT | --text TEXT | --message-file FILE) [--task new|current|ID] [--title T] [--send-id ID] [--dry-run]\n  The same as send, for a room named by id.",
  run: `sevabots run TARGET (TEXT | --text TEXT | --message-file FILE | -) [--task new|current|ID] [--title T]
                [--wait job|turn|none] [--timeout 30m] [--on-input exit|wait|stop] [--on-timeout leave|stop]
                [--strict] [--export DIR [--force]] [--send-id ID]
  Give a bot or room one job and wait until it, and every teammate it asked, is done.
  It starts a new conversation unless --task says otherwise, prints progress to stderr,
  then the final reply and the files it links. --export writes the job to DIR once it ends
  (a new or empty folder, checked before anything is sent; --force writes into a used one).
  --on-input: exit (3) when someone must answer, wait for the answer, or stop the job.
  --on-timeout: leave the work running, or stop it. --strict: a teammate that failed fails the run.
  Exit 0 done, 1 failed or stopped, 3 needs you, 4 timed out, 130 Ctrl-C (the work keeps running).
  ${T}`,
  wait: `sevabots wait TARGET [--for job|turn] [--timeout 30m] [--on-input …] [--on-timeout …] [--strict] [--since MS]
  Wait on a conversation already running (after run --wait none, Ctrl-C or a restarted CI step).
  --since MS (which run prints) keeps watching the same job, so one that ended meanwhile reports how.
  Nothing running: it returns at once (exit 0). Same exit codes as run.
  ${T}`,
  interrupt: `sevabots interrupt TARGET [--tree] [--dry-run]\n  Press Stop on a conversation. --tree also stops every teammate still working on its job.
  ${T}`,
  "new-bot": "sevabots new-bot NAME [--title T] [--team T] [--model INSTANCE/MODEL] [--effort E]\n  Make a bot.",
  "new-channel": "sevabots new-channel NAME --members A,B [--team T]\n  Make a room from bots, by name or id.",
  "set-model": "sevabots set-model BOT --model INSTANCE/MODEL [--effort E] [--task ID] [--dry-run]\n  Change an idle bot's model (or one idle conversation's, with --task).",
  edit: "sevabots edit BOT --message ID (TEXT | --text TEXT | --message-file FILE) [--task ID] [--dry-run]\n  Rewrite an earlier message of yours and have the bot answer again from there.",
  export: `sevabots export TARGET --out DIR [--root ID] [--since MS] [--max-files 200] [--max-screens 100] [--max-bytes 500MB] [--force]
  Write a conversation's job to DIR: the job tree, every transcript (secrets removed),
  the files its replies link to, and screen captures. --root keeps one job.
  ${T}`,
  events: `sevabots events [--thread ID]… [--job THREAD_ID [--until-settled]] [--kind K,…] [--since CURSOR] [--screens] [--jsonl]
  The server's live events, one JSON line each: messages, threads, bots and rooms, or the kinds --kind names
  (--kind message,runtime adds token-level events to messages).
  --job follows the threads of one conversation's job; --until-settled ends with it.`,
  team: "sevabots team apply FILE | team export --out FILE   (see help team apply, help team export)",
  "team apply": `sevabots team apply FILE [--dry-run | --check] [--prune] [--rotate-secrets] [--wait-idle 2m]
  Make the workspace match a team file (YAML or JSON): teams and briefs, bots, skills, Chiefs,
  rooms and engines. Prints the plan, then applies it; a second apply prints "No changes.".
  --dry-run only prints the plan; --check exits 6 if anything would change. --prune deletes bots
  and rooms the file leaves out, in teams marked prune: true. Keys come from { env } or { file },
  and a key already set is kept unless --rotate-secrets. docs/headless-cli.md has the format.`,
  "team export": "sevabots team export [--team NAME]… --out FILE\n  Write the workspace (or some teams) as a team file; skills go beside it, keys as placeholders,\n  and a key written into a soul, brief or skill is taken out.",
  engine: "sevabots engine set KIND … | engine list   (see help engine set)",
  "engine set": `sevabots engine set KIND (--key-env VAR | --key-file FILE) [--base-url URL] [--only-claude-api] [--install] [--rotate] [--no-check] [--dry-run]
  Give the workspace an engine key: claude, openai, openrouter, openai-compatible, xai, groq, greenference, modelgo, mistral or cerebras.
  The key is never printed. One already set is kept unless --rotate. A new key is tried at its provider first and is not
  saved when the provider refuses it; --no-check saves it anyway. --install installs the engine's
  command if it is not running already, so a script can run this on every start.
  With the command of a server made by the installer, send the key in: --key-file /dev/stdin < key.txt. It runs in a
  container, which sees neither your files nor your variables.
  claude: the key runs every Claude bot; --only-claude-api keeps it to "Claude (API key)" bots.`,
  "engine list": "sevabots engine list\n  The engines, whether each is ready, and which keys are set (never their values).",
  connect: `sevabots connect [URL] [--code CODE] --out FILE [--label NAME] [--client] [--force]
  Get a token for a workspace you reach over the network, saved to FILE (only you can read it). For yourself at a
  terminal, sevabots login is simpler. On a server you started with sevabots serve the code is made for you;
  for the desktop app or a server elsewhere, get one from Settings → Devices.
  Then use it: --url URL --token-file FILE (or OPENMAUSBOT_URL and OPENMAUSBOT_TOKEN).`,
  chat: `sevabots chat [BOT] [--thread ID]
  Your bots, group chats and conversations in this terminal, live. Without BOT it opens where someone wrote last.
  Enter sends. / lists the commands and @ your bots, Ctrl+K goes to any conversation, and F1 shows every key.
  Ctrl+C twice leaves; the bots keep working.`,
  mcp: "sevabots mcp\n  Serve the Seva Bots MCP tools on stdin and stdout, for an agent (docs/mcp-server.md).",
  completion: `sevabots completion [zsh|bash|fish|powershell]
  Finish commands, options and the names of your bots, rooms and conversations with Tab.
  Without a shell it says how to turn this on in yours; with one it prints the script for it.`,
  token: "sevabots token create NAME --out FILE … | token list | token revoke ID   (see help token create)",
  "token create": `sevabots token create NAME --out FILE [--scope client|admin] [--expires 90d] [--force]
  An access token for CI and scripts, saved to FILE (only you can read it) and never printed.
  It ends on its date (--expires, at most the server's session limit: 180 days unless OMB_SESSION_MAX_DAYS)
  and never renews. --scope client (the default) can chat and answer approvals; admin can change settings.
  Then: --url URL --token-file FILE. It is listed with sevabots sessions too.`,
  "token list": "sevabots token list\n  The access tokens, their scope, when each ends and when it was last used (never the token).",
  "token revoke": "sevabots token revoke ID\n  End an access token at once (sevabots token list shows the ids).",
  platform: "sevabots platform provision|install|rotate|recover|disable BOT --tenant TENANT …   (see help platform provision)",
  "platform provision": `sevabots platform provision BOT --tenant TENANT --name NAME --out FILE [--force] [--model INSTANCE/MODEL]
                [--title T] [--instructions TEXT] [--no-test]
sevabots platform install|rotate|recover BOT --tenant TENANT --out FILE [--force]
sevabots platform disable BOT --tenant TENANT
  The embedded platform's tenant installations (docs/platform-operators.md). Run them on the server itself: the
  installation route answers only there, or on a private admin origin (OMB_PLATFORM_ADMIN_ORIGIN).
  provision makes bot BOT (an id of 8 to 128 letters, digits, - or _) for admins only, with no computer, apps or MCP
  servers, and installs it for TENANT; if the installation is refused, the bot is removed again. Then it sends the bot one
  short test message with the new key and prints the reply, or what to fix; --no-test leaves that out. A failed test
  changes nothing: the bot and its keys stay, and the exit code is 0. With --out - it is sent only when OMB_KEYS_KEPT=1
  says the keys are kept as they arrive. install does the same, without the test, for a bot
  you already have. rotate issues new keys and ends the old ones; recover issues them after a restore.
  The keys (key, workerKey, monitorKey, endpoint) go to FILE, which only you can read; FILE is opened before the server is
  asked, so one that cannot be written changes nothing. --out - sends them to standard output instead, which must not be
  a terminal; they are never in --json. disable ends the installation, deletes its platform history and switches the
  bot's Bot API off. One tenant is free; more need a licence key that allows more. Installations made without a tenant
  count together as one tenant.`,
  "platform install": "sevabots platform install BOT --tenant TENANT --out FILE [--force]\n  Install a bot you already have for TENANT (see help platform provision).",
  "platform rotate": "sevabots platform rotate BOT --tenant TENANT --out FILE [--force]\n  New keys for an installation; the old ones stop working (see help platform provision).",
  "platform recover": "sevabots platform recover BOT --tenant TENANT --out FILE [--force]\n  New keys for an installation on hold after a restore (docs/platform-operations.md).",
  "platform disable": "sevabots platform disable BOT --tenant TENANT\n  End an installation: its keys stop working, its platform history is deleted and the bot's Bot API is switched off.",
};

export interface HeadlessOptions {
  env?: NodeJS.ProcessEnv;
  io?: HeadlessIo;
  callTool?: ClientDeps["callTool"];
  request?: ClientDeps["request"];
  /** control-omb: never change something on a server it merely found. */
  requireExplicitForMutations?: boolean;
  defaultWaitMs?: number;
  signal?: AbortSignal;
  /** Tests: stand-ins for macOS `security`, the platform, the terminal and the browser. */
  security?: SecurityRunner;
  platform?: NodeJS.Platform;
  interactive?: boolean;
  confirm?: (question: string) => Promise<boolean>;
  openBrowser?: (url: string) => Promise<boolean>;
  /** Tests: a stand-in for the test message `platform provision` sends. */
  tryBot?: typeof tryBot;
}

const VERBS: Record<string, (ctx: VerbContext) => Promise<VerbOutcome>> = {
  doctor, bots: list, channels: list, models: list, messages, send, "send-channel": send, run: runVerb, wait: waitVerb,
  interrupt, "new-bot": newBot, "new-channel": newChannel, "set-model": setModel, edit, export: exportVerb, events: eventsVerb,
  "team apply": teamApplyVerb, "team export": teamExportVerb, "engine set": engineVerb, "engine list": engineVerb, connect: connectVerb,
  "token create": tokenVerb, "token list": tokenVerb, "token revoke": tokenVerb,
  "platform provision": platformVerb, "platform install": platformVerb, "platform rotate": platformVerb, "platform recover": platformVerb,
  "platform disable": platformVerb,
  chat: async (ctx) => (await import("./chat/verb.ts")).chatVerb(ctx),
  login: loginVerb, logout: logoutVerb, whoami: whoamiVerb, use: useVerb, servers: serversVerb, status: statusVerb,
  "bots list": list, "bots get": botsVerb, "bots delete": botsVerb, "bots pause": botsVerb, "bots resume": botsVerb, "bots stop": botsVerb,
  stop: stopVerb, "threads list": threadsVerb, "threads clear": threadsVerb, "threads delete": threadsVerb, "threads archive": threadsVerb, "threads unarchive": threadsVerb,
  "computers list": computersVerb, "computers start": computersVerb, "computers sleep": computersVerb, completion: completionVerb,
};

async function execute(argv: readonly string[], options: HeadlessOptions, io: HeadlessIo): Promise<{ outcome: VerbOutcome; output: Output; client?: HeadlessClient }> {
  const helpFor = argv[0] === "help" ? argv.slice(1).join(" ") : undefined;
  const parsed = helpFor !== undefined ? { verb: helpFor, flags: { help: true }, positionals: [] } : parseCommand(argv);
  const output = new Output(io, { json: parsed.flags.json === true, quiet: parsed.flags.quiet === true });
  if (parsed.flags.help) {
    const text = (parsed.verb ? VERB_HELP[parsed.verb] ?? VERB_HELP[parsed.verb.split(" ")[0]!] ?? helpOn(parsed.verb) : undefined) ?? HEADLESS_USAGE;
    return { outcome: { result: { help: text }, exitCode: EXIT.done, human: [text], view: helpView(text) }, output };
  }
  if (parsed.verb === "mcp") {
    await (await loadMcp()).runStdio();
    return { outcome: { result: null, exitCode: EXIT.done, human: [], printed: true }, output };
  }
  const env = options.env ?? process.env;
  const botShell = inBotShell(env);
  // control-omb drives fixtures only: a saved sign-in would point it at the person's own workspace.
  const saved = botShell || options.requireExplicitForMutations ? null : new SavedServers({ env, ...(options.platform ? { platform: options.platform } : {}), ...(options.security ? { security: options.security } : {}) });
  let client: HeadlessClient | undefined;
  let opening: Promise<HeadlessClient> | undefined;
  const open = (): Promise<HeadlessClient> => openClient(parsed.flags, { env, ...(options.callTool ? { callTool: options.callTool } : {}),
    ...(options.request ? { request: options.request } : {}), requireExplicitForMutations: options.requireExplicitForMutations === true,
    ...(saved ? { saved } : {}) },
  MUTATING_VERBS.has(parsed.verb)).then((opened) => (client = opened), (error) => {
    opening = undefined;
    throw error;
  });
  const ctx: VerbContext = {
    verb: parsed.verb, flags: parsed.flags, positionals: parsed.positionals, env, io, output,
    client: (again = false) => (opening = (!again && opening) || open()),
    signal: options.signal ?? new AbortController().signal,
    defaultWaitMs: options.defaultWaitMs ?? 30 * 60_000,
    botShell, saved,
    interactive: options.interactive ?? terminalPresent(),
    confirm: options.confirm ?? ((question) => askOnTerminal(question, io)),
    openBrowser: options.openBrowser ?? openInBrowser,
    ...(options.tryBot ? { tryBot: options.tryBot } : {}),
  };
  try {
    return { outcome: await VERBS[parsed.verb]!(ctx), output, ...(client ? { client } : {}) };
  } catch (error) {
    output.settle();
    throw await explain(error, client?.baseUrl, { botShell, ...(client ? { identity: client.identity } : {}) });
  }
}

export async function runHeadlessCommand(argv: readonly string[], options: HeadlessOptions = {}): Promise<unknown> {
  const quiet: HeadlessIo = { out: () => undefined, err: () => undefined, readStdin: async () => "" };
  const { outcome } = await execute(argv, options, options.io ?? quiet);
  return outcome.result;
}

/** These stop waiting on Ctrl-C (the work goes on) and say how to pick it up again; every other verb just ends. */
const stopsWaitingOnCtrlC = ([verb, ...rest]: readonly string[]): boolean =>
  ["run", "wait", "events"].includes(verb ?? "") || (verb === "status" && (rest.includes("--watch") || rest.includes("-w")));

export async function runHeadless(argv: readonly string[], options: HeadlessOptions = {}): Promise<number> {
  const io = options.io ?? processIo();
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  if (stopsWaitingOnCtrlC(argv)) process.once("SIGINT", onSignal);
  const json = argv.includes("--json");
  try {
    const { outcome, output } = await execute(argv, { ...options, signal: options.signal ?? controller.signal }, io);
    if (!outcome.printed) await output.result(outcome);
    return outcome.exitCode;
  } catch (error) {
    const reported = error instanceof HeadlessError ? error : await explain(error);
    new Output(io, { json }).error(reported, options.env ?? process.env);
    return reported.exitCode;
  } finally {
    process.removeListener("SIGINT", onSignal);
  }
}
