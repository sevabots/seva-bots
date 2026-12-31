import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { setLanguageChoice } from "@/lib/language-preference";
import { useActiveLocale } from "@/lib/use-active-locale";

/** One-click English / ਪੰਜਾਬੀ switch in the sidebar footer; changes the whole app immediately and is remembered. */
export function SidebarLanguageToggle({ compact = false, className }: { compact?: boolean; className?: string }) {
  const locale = useActiveLocale();
  const isPunjabi = locale === "pa" || locale.startsWith("pa-");
  const label = t("sidebar.menu.language");

  if (compact) {
    const next = isPunjabi ? "en" : "pa";
    const text = isPunjabi ? "EN" : "ਪੰ";
    return (
      <button
        type="button"
        data-sidebar-language-toggle="compact"
        aria-label={`${label}: ${isPunjabi ? "English" : "ਪੰਜਾਬੀ"}`}
        title={isPunjabi ? "Switch to English" : "ਪੰਜਾਬੀ ਵਿੱਚ ਬਦਲੋ"}
        onClick={() => setLanguageChoice(next)}
        className={cn(
          "flex size-[46px] shrink-0 items-center justify-center rounded-xl text-[12px] font-semibold text-ink-secondary transition-colors hover:bg-raised hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
          className,
        )}
      >
        {text}
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label={label}
      data-sidebar-language-toggle=""
      className={cn(
        "inline-flex h-8 shrink-0 items-center rounded-full border border-hairline bg-ink/[0.04] p-0.5 text-[11px] font-medium",
        className,
      )}
    >
      <button
        type="button"
        data-lang-option="en"
        aria-pressed={!isPunjabi}
        onClick={() => setLanguageChoice("en")}
        className={cn(
          "h-full rounded-full px-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus",
          !isPunjabi ? "bg-card text-ink shadow-xs" : "text-ink-secondary hover:text-ink",
        )}
      >
        EN
      </button>
      <button
        type="button"
        data-lang-option="pa"
        aria-pressed={isPunjabi}
        onClick={() => setLanguageChoice("pa")}
        className={cn(
          "h-full rounded-full px-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus",
          isPunjabi ? "bg-card text-ink shadow-xs" : "text-ink-secondary hover:text-ink",
        )}
      >
        ਪੰਜਾਬੀ
      </button>
    </div>
  );
}
