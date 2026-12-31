import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, type ConfigStatus } from "@/state/store";
import { sameDrawnBots } from "@/lib/drawn-bots";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { Select } from "./Select";
import { SETTINGS_INLINE_INPUT, SettingRow, Switch } from "./SettingsPrimitives";

type DoneGate = NonNullable<ConfigStatus["doneGate"]>;

export const MIN_DONE_PER_DAY = 1;
export const MAX_DONE_PER_DAY = 1000;
export const MIN_DONE_COOLDOWN = 0;
export const MAX_DONE_COOLDOWN = 1440;

function parseBoundedInt(raw: string, min: number, max: number): number | null {
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

export function DoneGateSettings() {
  const config = useStoreSelector((s) => s.config), bots = useStoreSelector((s) => s.bots, sameDrawnBots);
  const dispatch = useStoreDispatch();
  const current = config?.doneGate;
  const [maxPerDay, setMaxPerDay] = useState(() => String(current?.maxPerDay ?? 20));
  const [cooldown, setCooldown] = useState(() => String(current?.cooldownMinutes ?? 20));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  useEffect(() => {
    if (!current) return;
    setMaxPerDay(String(current.maxPerDay));
    setCooldown(String(current.cooldownMinutes));
  }, [current?.maxPerDay, current?.cooldownMinutes]);

  if (!current) return null;

  const save = async (next: DoneGate) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const payload: Record<string, unknown> = {
        enabled: next.enabled,
        maxPerDay: next.maxPerDay,
        cooldownMinutes: next.cooldownMinutes,
        skipBotIds: next.skipBotIds,
        ...(next.verifierBotId ? { verifierBotId: next.verifierBotId } : {}),
      };
      const config = await api<ConfigStatus>("/api/config", {
        method: "PUT",
        body: JSON.stringify({ doneGate: payload }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.doneGate.error"));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const commitNumber = (field: "maxPerDay" | "cooldownMinutes", raw: string, min: number, max: number) => {
    const parsed = parseBoundedInt(raw, min, max);
    if (parsed === null) {
      setError(field === "maxPerDay" ? t("settings.doneGate.maxPerDayRange") : t("settings.doneGate.cooldownRange"));
      return;
    }
    if (parsed === current[field]) {
      setError("");
      return;
    }
    void save({ ...current, [field]: parsed });
  };

  return (
    <div data-settings-block="done-gate" className="contents">
      <SettingRow
        title={t("settings.doneGate.title")}
        subtitle={t("settings.doneGate.line")}
        message={error ? <span role="alert" className="text-danger">{error}</span> : undefined}
      >
        <Switch
          id="done-gate-enabled"
          checked={current.enabled}
          disabled={saving}
          aria-label={t("settings.doneGate.enable")}
          onClick={() => void save({ ...current, enabled: !current.enabled })}
        />
      </SettingRow>
      {current.enabled && (
        <>
          <SettingRow title={t("settings.doneGate.verifier")} subtitle={t("settings.doneGate.verifierLine")}>
            <Select
              id="done-gate-verifier"
              aria-label={t("settings.doneGate.verifier")}
              value={current.verifierBotId}
              disabled={saving}
              onChange={(event) => void save({ ...current, verifierBotId: event.target.value })}
            >
              <option value="">{t("settings.doneGate.noVerifier")}</option>
              {bots.map((bot) => (
                <option key={bot.id} value={bot.id}>{bot.name}</option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow title={t("settings.doneGate.maxPerDay")} subtitle={t("settings.doneGate.maxPerDayLine")}>
            <span className="flex w-[160px] items-center gap-2 text-[13px] leading-5 text-ink-secondary">
              <input
                id="done-gate-max-per-day"
                type="number"
                min={MIN_DONE_PER_DAY}
                max={MAX_DONE_PER_DAY}
                step={1}
                inputMode="numeric"
                value={maxPerDay}
                disabled={saving}
                aria-label={t("settings.doneGate.maxPerDay")}
                onChange={(event) => { setMaxPerDay(event.target.value); setError(""); }}
                onBlur={() => commitNumber("maxPerDay", maxPerDay, MIN_DONE_PER_DAY, MAX_DONE_PER_DAY)}
                onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                className={cn(SETTINGS_INLINE_INPUT, "w-auto min-w-0 flex-1")}
              />
            </span>
          </SettingRow>
          <SettingRow title={t("settings.doneGate.cooldown")} subtitle={t("settings.doneGate.cooldownLine")}>
            <span className="flex w-[160px] items-center gap-2 text-[13px] leading-5 text-ink-secondary">
              <input
                id="done-gate-cooldown"
                type="number"
                min={MIN_DONE_COOLDOWN}
                max={MAX_DONE_COOLDOWN}
                step={1}
                inputMode="numeric"
                value={cooldown}
                disabled={saving}
                aria-label={t("settings.doneGate.cooldown")}
                onChange={(event) => { setCooldown(event.target.value); setError(""); }}
                onBlur={() => commitNumber("cooldownMinutes", cooldown, MIN_DONE_COOLDOWN, MAX_DONE_COOLDOWN)}
                onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                className={cn(SETTINGS_INLINE_INPUT, "w-auto min-w-0 flex-1")}
              />
              {t("settings.mcpCalls.minutes")}
            </span>
          </SettingRow>
        </>
      )}
    </div>
  );
}
