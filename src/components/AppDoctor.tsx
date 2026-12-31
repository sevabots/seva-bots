import { useState } from "react";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { localizeDoctorCheck } from "@/lib/doctor-i18n";
import { useActiveLocale } from "@/lib/use-active-locale";
import { SettingRow } from "./SettingsPrimitives";
import type { SelfReport } from "../../shared/self-report";

/** The setup check on a button. It shows what the server's own doctor (server/self-doctor.ts) found, the same list a bot reads out in chat. */
export function AppDoctor() {
  useActiveLocale();
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<SelfReport>();
  const [error, setError] = useState("");
  return <SettingRow title={t("settings.doctor.title")} message={<>
    {error && <p role="alert">{error}</p>}
    {report && <ul role="status">{report.checks.map((check) => {
      const shown = localizeDoctorCheck(check);
      return <li key={check.id}>
        {t(check.status === "ok" ? "settings.doctor.ok" : "settings.doctor.needsYou")} · {shown.title}: {shown.lines.join(" ")}{check.status !== "ok" && shown.instruction ? ` ${shown.instruction}` : ""}
      </li>;
    })}</ul>}
  </>}><button type="button" className="ui-button" disabled={busy} onClick={async () => {
    setBusy(true); setError("");
    try { setReport(await api("/api/doctor") as SelfReport); }
    catch { setError(t("settings.doctor.error")); }
    finally { setBusy(false); }
  }}>{t(busy ? "settings.doctor.checking" : "settings.doctor.check")}</button></SettingRow>;
}
