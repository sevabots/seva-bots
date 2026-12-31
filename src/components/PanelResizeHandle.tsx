import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import { t } from "@/lib/i18n";
import { PANEL_MAX_WIDTH, PANEL_MIN_WIDTH } from "./computer-panel-resize";

/** The left edge of a right-side panel: drag it, or focus it and press ←/→, to make the panel wider or narrower. */
export function PanelResizeHandle({ resize }: {
  resize: {
    maxWidth?: number;
    separatorRef: RefObject<HTMLDivElement | null>;
    separatorWidth: number | null;
    onSeparatorKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
    onResizeStart: (event: PointerEvent<HTMLDivElement>) => void;
    onResizeMove: (event: PointerEvent<HTMLDivElement>) => void;
    onResizeEnd: (event: PointerEvent<HTMLDivElement>) => void;
  };
}) {
  return <div
    ref={resize.separatorRef}
    role="separator"
    aria-orientation="vertical"
    aria-label={t("computer.resizeAria")}
    aria-valuemin={PANEL_MIN_WIDTH}
    aria-valuemax={resize.maxWidth ?? PANEL_MAX_WIDTH}
    aria-valuenow={resize.separatorWidth ?? undefined}
    tabIndex={0}
    onKeyDown={resize.onSeparatorKeyDown}
    onPointerDown={resize.onResizeStart}
    onPointerMove={resize.onResizeMove}
    onPointerUp={resize.onResizeEnd}
    onPointerCancel={resize.onResizeEnd}
    className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize hover:bg-accent/40 focus-visible:bg-accent/60 max-md:hidden"
  />;
}
