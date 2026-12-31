import { ListTree } from "lucide-react";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

/** Chat header button for the work log: every step and command of this chat, each one opens to its input and output
 * (InspectorPanel, Run tab). */
export function WorkLogButton() {
  const inspectorOpen = useStoreSelector((s) => s.inspectorOpen), dispatch = useStoreDispatch();
  return <button
    type="button"
    data-testid="work-log-button"
    onClick={() => dispatch({ type: "toggleInspector" })}
    className={cn(
      "flex size-8 items-center justify-center rounded-full transition-colors hover:bg-ink/[0.06]",
      inspectorOpen ? "text-accent" : "text-ink-secondary hover:text-ink",
    )}
    title={t("chat.workPanel")} aria-label={t("chat.workPanel")} aria-pressed={inspectorOpen}
  >
    <ListTree size={18} />
  </button>;
}
