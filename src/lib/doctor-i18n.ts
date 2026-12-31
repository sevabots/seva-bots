import { activeLocale, t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import type { SelfReport } from "../../shared/self-report";

type DoctorCheck = SelfReport["checks"][number];

const TITLE_KEYS: Readonly<Record<string, LocaleKey>> = {
  engines: "settings.doctor.check.engines",
  version: "settings.doctor.check.version",
  computers: "settings.doctor.check.computers",
  places: "settings.doctor.check.places",
  disk: "settings.doctor.check.disk",
  data: "settings.doctor.check.data",
  tools: "settings.doctor.check.tools",
  voice: "settings.doctor.check.voice",
  settings: "settings.doctor.check.settings",
};

const EXACT_LINES: Readonly<Record<string, LocaleKey>> = {
  "No AI engine is set up.": "settings.doctor.line.noEngine",
  "This bot's engine is not set up any more.": "settings.doctor.line.botEngineGone",
  "No linked computers.": "settings.doctor.line.noComputers",
  "The app has listed no other place of this person's.": "settings.doctor.line.noPlaces",
  "Free space could not be read here.": "settings.doctor.line.diskUnreadable",
  "No tool servers are turned on.": "settings.doctor.line.noTools",
  "Local voice is not the selected voice.": "settings.doctor.line.voiceNotSelected",
  "Local voice answers.": "settings.doctor.line.voiceOk",
  "Local voice does not answer.": "settings.doctor.line.voiceDown",
  "Nothing disagrees.": "settings.doctor.line.nothingDisagrees",
  "New bots start on an engine that is not set up any more.": "settings.doctor.line.defaultEngineGone",
  "The check itself failed.": "settings.doctor.line.checkFailedShort",
  "Pick another model for this bot in its settings.": "settings.doctor.instr.pickModel",
  "Pick another model in this bot's settings.": "settings.doctor.instr.pickModel",
  "Change it in Settings; app_settings find names where.": "settings.doctor.instr.changeInSettings",
  "With the app closed, `sevabots doctor --data --fix` repairs what is safe to; it copies what it changes first.": "settings.doctor.instr.dataFix",
};

function localizeAgo(raw: string): string {
  if (raw === "less than an hour ago") return t("settings.doctor.ago.lessThanHour");
  const h = /^(\d+) hours? ago$/.exec(raw);
  if (h) return t("settings.doctor.ago.hours", { count: h[1]! });
  const d = /^(\d+) days ago$/.exec(raw);
  if (d) return t("settings.doctor.ago.days", { count: d[1]! });
  return raw;
}

function localizePlacePath(place: string): string {
  const settings = t("settings.title");
  const ai = t("settings.group.ai");
  const providers = t("settings.ai.providers");
  const apiKeys = t("settings.section.connections");
  const general = t("settings.section.general");
  const phoneDevices = t("settings.section.phoneDevices");
  return place
    .replaceAll("Settings → AI → Providers", `${settings} → ${ai} → ${providers}`)
    .replaceAll("Settings → AI → API keys", `${settings} → ${ai} → ${apiKeys}`)
    .replaceAll("Settings → General", `${settings} → ${general}`)
    .replaceAll("Settings → Phone & devices", `${settings} → ${phoneDevices}`);
}

export function localizeDoctorLine(line: string): string {
  if (activeLocale() === "en") return line;
  const exact = EXACT_LINES[line];
  if (exact) return t(exact);

  let m: RegExpExecArray | null;
  if ((m = /^(.+): ready, signed in\.$/.exec(line))) return t("settings.doctor.line.engineReadySignedIn", { name: m[1]! });
  if ((m = /^(.+): ready\.$/.exec(line))) return t("settings.doctor.line.engineReady", { name: m[1]! });
  if ((m = /^(.+): being installed right now\.$/.exec(line))) return t("settings.doctor.line.engineInstalling", { name: m[1]! });
  if ((m = /^(.+): its status check did not finish; it is checked again\.$/.exec(line))) return t("settings.doctor.line.engineBusy", { name: m[1]! });
  if ((m = /^(.+): not installed\.$/.exec(line))) return t("settings.doctor.line.engineMissing", { name: m[1]! });
  if ((m = /^(.+): can't run right now; the owner of this server can see why in Settings\.$/.exec(line))) return t("settings.doctor.line.engineDownMember", { name: m[1]! });
  if ((m = /^(.+): not signed in\. To fix: sign in with your (.+) account in (.+); a subscription on that account covers it, no API key\.$/.exec(line))) {
    return t("settings.doctor.line.engineSignInSubscription", { name: m[1]!, account: m[2]!, place: localizePlacePath(m[3]!) });
  }
  if ((m = /^(.+): not signed in\. To fix: sign in with your (.+) account in (.+); no API key needed\.$/.exec(line))) {
    return t("settings.doctor.line.engineSignInNoKey", { name: m[1]!, account: m[2]!, place: localizePlacePath(m[3]!) });
  }
  if ((m = /^(.+): not signed in\. To fix: sign in from (.+)\.$/.exec(line))) {
    return t("settings.doctor.line.engineSignInFrom", { name: m[1]!, place: localizePlacePath(m[2]!) });
  }
  if ((m = /^(.+): not signed in\. To fix: run `([^`]+)` in a terminal on the computer the bots run on, or follow (.+)\.$/.exec(line))) {
    return t("settings.doctor.line.engineSignInCommand", { name: m[1]!, command: m[2]!, place: localizePlacePath(m[3]!) });
  }
  if ((m = /^(.+): not set up yet\. To fix: sign in with your (.+) account in (.+); a subscription on that account covers it, no API key \(the app installs it first\)\.$/.exec(line))) {
    return t("settings.doctor.line.engineNotSetUpSubscription", { name: m[1]!, account: m[2]!, place: localizePlacePath(m[3]!) });
  }
  if ((m = /^(.+): not set up yet\. To fix: sign in with your (.+) account in (.+); no API key needed \(the app installs it first\)\.$/.exec(line))) {
    return t("settings.doctor.line.engineNotSetUpNoKey", { name: m[1]!, account: m[2]!, place: localizePlacePath(m[3]!) });
  }
  if ((m = /^(.+): can't run: (.+)$/.exec(line))) return t("settings.doctor.line.engineCantRunReason", { name: m[1]!, reason: m[2]! });
  if ((m = /^(.+): can't run\. Not signed in\.$/.exec(line))) return t("settings.doctor.line.engineSignedOut", { name: m[1]! });
  if ((m = /^(.+): can't run\.$/.exec(line))) return t("settings.doctor.line.engineCantRun", { name: m[1]! });
  if ((m = /^(\d+) other engines? (?:is|are) not set up; no bot uses (?:it|them)\.$/.exec(line))) return t("settings.doctor.line.unusedEngines", { count: m[1]! });

  if ((m = /^This is Seva Bots (.+)\. Whether a newer one is out could not be checked here; the app checks for updates itself\.$/.exec(line))) return t("settings.doctor.line.versionUnknown", { version: m[1]! });
  if ((m = /^This is Seva Bots (.+), the newest\.$/.exec(line))) return t("settings.doctor.line.versionNewest", { version: m[1]! });
  if ((m = /^This is Seva Bots (.+), newer than the last release this install follows \(([^)]+)\)\.$/.exec(line))) return t("settings.doctor.line.versionAhead", { version: m[1]!, latest: m[2]! });
  if ((m = /^This is Seva Bots ([^;]+); ([^ ]+) is out\.$/.exec(line))) return t("settings.doctor.line.versionOut", { version: m[1]!, latest: m[2]! });

  if ((m = /^(.+): connected\.$/.exec(line))) return t("settings.doctor.line.computerConnected", { name: m[1]! });
  if ((m = /^(.+): not connected, last seen (.+)\.$/.exec(line))) return t("settings.doctor.line.computerOfflineSeen", { name: m[1]!, when: localizeAgo(m[2]!) });
  if ((m = /^(.+): not connected\.$/.exec(line))) return t("settings.doctor.line.computerOffline", { name: m[1]! });

  if ((m = /^(.+) \(([^)]+)\): the app no longer lists it\.$/.exec(line))) return t("settings.doctor.line.placeAway", { name: m[1]!, kind: m[2]! });
  if ((m = /^(.+) \(([^)]+)\): the app could not read it yet\.$/.exec(line))) return t("settings.doctor.line.placeUnseen", { name: m[1]!, kind: m[2]! });
  if ((m = /^(.+) \(([^)]+)\): last reached (.+)\.$/.exec(line))) return t("settings.doctor.line.placeSeen", { name: m[1]!, kind: m[2]!, when: localizeAgo(m[3]!) });

  if ((m = /^([0-9.]+) GB free of (\d+) GB where the data folder is\.$/.exec(line))) return t("settings.doctor.line.diskSpace", { free: m[1]!, total: m[2]! });
  if ((m = /^(\d+) checks of the data folder found nothing wrong\.$/.exec(line))) return t("settings.doctor.line.dataOk", { count: m[1]! });
  if ((m = /^(.+): a problem was found when this version first started\.$/.exec(line))) return t("settings.doctor.line.dataAtStart", { id: m[1]! });

  if ((m = /^(.+): the remote tool answers\.$/.exec(line))) return t("settings.doctor.line.toolRemoteOk", { name: m[1]! });
  if ((m = /^(.+): the local tool answers\.$/.exec(line))) return t("settings.doctor.line.toolLocalOk", { name: m[1]! });
  if ((m = /^(.+): the remote tool does not answer\.$/.exec(line))) return t("settings.doctor.line.toolRemoteDown", { name: m[1]! });
  if ((m = /^(.+): the local tool did not start\.$/.exec(line))) return t("settings.doctor.line.toolLocalDown", { name: m[1]! });

  if ((m = /^(.+) is set to an engine that is not set up any more\.$/.exec(line))) return t("settings.doctor.line.botEngineRemoved", { name: m[1]! });
  if ((m = /^The check itself failed: (.+)$/.exec(line))) return t("settings.doctor.line.checkFailed", { reason: m[1]! });

  // Instructions
  if ((m = /^Connect one in (.+)\.$/.exec(line))) return t("settings.doctor.instr.connectEngine", { place: localizePlacePath(m[1]!) });
  if ((m = /^Open the engine in (.+): its card says how to install it or sign in\.$/.exec(line))) return t("settings.doctor.instr.openEngine", { place: localizePlacePath(m[1]!) });
  if ((m = /^Update with `([^`]+)`, or from (.+)\.$/.exec(line))) return t("settings.doctor.instr.updateCmd", { command: m[1]!, place: localizePlacePath(m[2]!) });
  if ((m = /^Update from (.+)\.$/.exec(line))) return t("settings.doctor.instr.updateFrom", { place: localizePlacePath(m[1]!) });
  if ((m = /^Free some space on that disk \((.+) shows what uses it\): a full disk stops saves, memory and checkpoints\.$/.exec(line))) return t("settings.doctor.instr.freeDisk", { place: localizePlacePath(m[1]!) });
  if ((m = /^Start your local voice service and check its address and token in (.+)\.$/.exec(line))) return t("settings.doctor.instr.startVoice", { place: localizePlacePath(m[1]!) });
  if ((m = /^Open the tool in (.+) and check its (?:command, )?address and sign-in\.$/.exec(line))) return t("settings.doctor.instr.checkTool", { place: localizePlacePath(m[1]!) });
  if ((m = /^Open Seva Bots on that computer and check it is awake and online; (.+) shows its link\.$/.exec(line))) return t("settings.doctor.instr.checkComputer", { place: localizePlacePath(m[1]!) });
  if ((m = /^Open the desktop app: it reaches each place again, and (.+) shows any that needs signing in again\.$/.exec(line))) return t("settings.doctor.instr.checkPlaces", { place: localizePlacePath(m[1]!) });

  return line;
}

export function localizeDoctorCheck(check: DoctorCheck): { title: string; lines: string[]; instruction?: string } {
  if (activeLocale() === "en") return { title: check.title, lines: check.lines, instruction: check.instruction };
  const titleKey = TITLE_KEYS[check.id];
  return {
    title: titleKey ? t(titleKey) : check.title,
    lines: check.lines.map(localizeDoctorLine),
    instruction: check.instruction ? localizeDoctorLine(check.instruction) : undefined,
  };
}
