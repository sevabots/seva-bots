#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const enPath = fileURLToPath(new URL("../src/locales/en.json", import.meta.url));
const paPath = fileURLToPath(new URL("../src/locales/pa.json", import.meta.url));

export const CHOSEN_GROUPS = [
  "sidebar",
  "chat",
  "composer",
  "native",
  "settings",
  "routines",
  "automations",
  "approval",
  "approvalMode",
  "inbox",
  "voice",
  "memory",
  "skills",
  "skillsFinder",
  "browser",
  "files",
  "liveBuild",
  "computer",
  "lending",
  "serverError",
  "model",
];

// Devanagari letters, digits and signs (excluding U+0964 '।' and U+0965 '॥', which Unicode shares with Gurmukhi as danda/double-danda).
const DEVANAGARI = /[\u0900-\u0963\u0966-\u097F]/;

function placeholders(text) {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

export function validatePunjabiLocale(
  en = JSON.parse(readFileSync(enPath, "utf8")),
  pa = JSON.parse(readFileSync(paPath, "utf8")),
) {
  const errors = [];
  for (const [key, value] of Object.entries(pa)) {
    if (!Object.hasOwn(en, key)) {
      errors.push(`unknown key (missing in en.json): ${key}`);
      continue;
    }
    if (typeof value !== "string" || value.trim().length === 0) {
      errors.push(`empty value: ${key}`);
      continue;
    }
    if (DEVANAGARI.test(value)) {
      errors.push(`Devanagari script found: ${key} -> ${value}`);
    }
    const enPh = placeholders(en[key]);
    const paPh = placeholders(value);
    if (enPh.join(",") !== paPh.join(",")) {
      errors.push(`placeholder mismatch: ${key} (en: [${enPh.join(", ")}], pa: [${paPh.join(", ")}])`);
    }
  }

  const groupCounts = new Map();
  for (const key of Object.keys(en)) {
    const group = key.split(".")[0];
    const entry = groupCounts.get(group) ?? { total: 0, done: 0 };
    entry.total += 1;
    if (Object.hasOwn(pa, key)) entry.done += 1;
    groupCounts.set(group, entry);
  }

  let chosenDone = 0;
  let chosenTotal = 0;
  const chosenBreakdown = CHOSEN_GROUPS.map((group) => {
    const { done = 0, total = 0 } = groupCounts.get(group) ?? {};
    chosenDone += done;
    chosenTotal += total;
    return { group, done, total };
  });

  const untranslatedGroups = [...groupCounts.entries()]
    .filter(([, { done }]) => done === 0)
    .map(([group, { total }]) => ({ group, total }))
    .sort((a, b) => b.total - a.total);

  return {
    ok: errors.length === 0,
    errors,
    totalEn: Object.keys(en).length,
    totalPa: Object.keys(pa).length,
    chosenDone,
    chosenTotal,
    chosenBreakdown,
    untranslatedGroups,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const report = validatePunjabiLocale();
  console.log(`Punjabi locale check: ${report.totalPa} / ${report.totalEn} total keys`);
  console.log(`Chosen everyday groups: ${report.chosenDone} / ${report.chosenTotal} keys (${((report.chosenDone / Math.max(1, report.chosenTotal)) * 100).toFixed(1)}%)`);
  for (const { group, done, total } of report.chosenBreakdown) {
    if (total === 0) continue;
    const pct = ((done / total) * 100).toFixed(0).padStart(3, " ");
    console.log(`  ${group.padEnd(16)} ${String(done).padStart(4)} / ${String(total).padStart(4)} (${pct}%)`);
  }
  console.log(`Groups still 100% English: ${report.untranslatedGroups.length}`);
  if (!report.ok) {
    console.error(`\nFAILED with ${report.errors.length} error(s):`);
    for (const err of report.errors.slice(0, 50)) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log("PASS: 0 errors (placeholders match, no empty values, no Devanagari, no unknown keys).");
}
