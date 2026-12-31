import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, type ConfigStatus } from "@/state/store";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { SETTINGS_INLINE_INPUT, SettingRow, Switch } from "./SettingsPrimitives";

type TurnBudget = NonNullable<ConfigStatus["turnBudget"]>;

export const MIN_TURN_TOKENS = 50_000;
export const MAX_TURN_TOKENS = 100_000_000;
export const MIN_WARN_PERCENT = 10;
export const MAX_WARN_PERCENT = 95;

function parseBoundedInt(raw: string, min: number, max: number): number | null {
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

export function TurnBudgetSettings() {
  const state = useStoreSelector((s) => ({ config: s.config }), sameFields);
  const dispatch = useStoreDispatch();
  const current = state.config?.turnBudget;
  const [ownerMax, setOwnerMax] = useState(() => String(current?.ownerMax ?? 3_000_000));
  const [autoMax, setAutoMax] = useState(() => String(current?.autoMax ?? 1_500_000));
  const [warnAt, setWarnAt] = useState(() => String(current?.warnAtPercent ?? 70));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  useEffect(() => {
    if (!current) return;
    setOwnerMax(String(current.ownerMax));
    setAutoMax(String(current.autoMax));
    setWarnAt(String(current.warnAtPercent));
  }, [current?.ownerMax, current?.autoMax, current?.warnAtPercent]);

  if (!current) return null;

  const save = async (next: TurnBudget) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const config = await api<ConfigStatus>("/api/config", {
        method: "PUT",
        body: JSON.stringify({ turnBudget: next }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.turnBudget.error"));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const commitNumber = (field: "ownerMax" | "autoMax" | "warnAtPercent", raw: string, min: number, max: number) => {
    const parsed = parseBoundedInt(raw, min, max);
    if (parsed === null) {
      setError(field === "warnAtPercent" ? t("settings.turnBudget.warnRange") : t("settings.turnBudget.tokenRange"));
      return;
    }
    if (parsed === current[field]) {
      setError("");
      return;
    }
    void save({ ...current, [field]: parsed });
  };

  return (
    <div data-settings-block="turn-budget" className="contents">
      <SettingRow
        title={t("settings.turnBudget.title")}
        subtitle={t("settings.turnBudget.line")}
        message={error ? <span role="alert" className="text-danger">{error}</span> : undefined}
      >
        <Switch
          id="turn-budget-enabled"
          checked={current.enabled}
          disabled={saving}
          aria-label={t("settings.turnBudget.enable")}
          onClick={() => void save({ ...current, enabled: !current.enabled })}
        />
      </SettingRow>
      {current.enabled && (
        <>
          <SettingRow title={t("settings.turnBudget.ownerMax")} subtitle={t("settings.turnBudget.ownerMaxLine")}>
            <span className="flex w-[160px] items-center gap-2 text-[13px] leading-5 text-ink-secondary">
              <input
                id="turn-budget-owner-max"
                type="number"
                min={MIN_TURN_TOKENS}
                max={MAX_TURN_TOKENS}
                step={50_000}
                inputMode="numeric"
                value={ownerMax}
                disabled={saving}
                aria-label={t("settings.turnBudget.ownerMax")}
                onChange={(event) => { setOwnerMax(event.target.value); setError(""); }}
                onBlur={() => commitNumber("ownerMax", ownerMax, MIN_TURN_TOKENS, MAX_TURN_TOKENS)}
                onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                className={cn(SETTINGS_INLINE_INPUT, "w-auto min-w-0 flex-1")}
              />
            </span>
          </SettingRow>
          <SettingRow title={t("settings.turnBudget.autoMax")} subtitle={t("settings.turnBudget.autoMaxLine")}>
            <span className="flex w-[160px] items-center gap-2 text-[13px] leading-5 text-ink-secondary">
              <input
                id="turn-budget-auto-max"
                type="number"
                min={MIN_TURN_TOKENS}
                max={MAX_TURN_TOKENS}
                step={50_000}
                inputMode="numeric"
                value={autoMax}
                disabled={saving}
                aria-label={t("settings.turnBudget.autoMax")}
                onChange={(event) => { setAutoMax(event.target.value); setError(""); }}
                onBlur={() => commitNumber("autoMax", autoMax, MIN_TURN_TOKENS, MAX_TURN_TOKENS)}
                onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                className={cn(SETTINGS_INLINE_INPUT, "w-auto min-w-0 flex-1")}
              />
            </span>
          </SettingRow>
          <SettingRow title={t("settings.turnBudget.warnAt")} subtitle={t("settings.turnBudget.warnAtLine")}>
            <span className="flex w-[160px] items-center gap-2 text-[13px] leading-5 text-ink-secondary">
              <input
                id="turn-budget-warn-at"
                type="number"
                min={MIN_WARN_PERCENT}
                max={MAX_WARN_PERCENT}
                step={5}
                inputMode="numeric"
                value={warnAt}
                disabled={saving}
                aria-label={t("settings.turnBudget.warnAt")}
                onChange={(event) => { setWarnAt(event.target.value); setError(""); }}
                onBlur={() => commitNumber("warnAtPercent", warnAt, MIN_WARN_PERCENT, MAX_WARN_PERCENT)}
                onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                className={cn(SETTINGS_INLINE_INPUT, "w-auto min-w-0 flex-1")}
              />
              %
            </span>
          </SettingRow>
        </>
      )}
    </div>
  );
}
