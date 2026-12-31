import { useState } from "react";
import { api, type ConfigStatus } from "@/state/store";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { t } from "@/lib/i18n";
import { LOCAL_VOICE_CONFIG, localVoiceSelected } from "../../shared/local-voice";

export function LocalVoiceSettings({ onVoice }: { onVoice: (voice: string) => void }) {
  const tts = useStoreSelector((s) => s.config?.tts), dispatch = useStoreDispatch();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="mt-3 text-[13px]">
      <button
        type="button"
        role="radio"
        aria-checked={localVoiceSelected(tts)}
        disabled={busy}
        className="rounded-lg bg-inset px-3 py-2 text-ink hover:bg-raised disabled:opacity-50"
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            const config = (await api("/api/config", { method: "PUT", body: JSON.stringify(LOCAL_VOICE_CONFIG) })) as ConfigStatus;
            dispatch({ type: "configStatus", config });
            onVoice("auto");
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {t("voice.local.label")}
      </button>
      <p className="mt-1 text-ink-secondary">{t("voice.local.help")}</p>
      {error && <p role="alert" className="mt-1 text-danger">{error}</p>}
    </div>
  );
}
