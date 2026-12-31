export type OrbState = "idle" | "connecting" | "listening" | "user-speaking" | "thinking" | "speaking" | "interrupted" | "offline" | "error";
const styles: Record<OrbState, { color: string; speed: number; pulse: number }> = {
  idle: { color: "#b47736", speed: 0.2, pulse: 0.2 },
  connecting: { color: "#ffb347", speed: 1.2, pulse: 0.7 },
  listening: { color: "#ff9933", speed: 0.4, pulse: 0.4 },
  "user-speaking": { color: "#eab344", speed: 0.8, pulse: 0.6 },
  thinking: { color: "#8275ce", speed: 1.3, pulse: 0.5 },
  speaking: { color: "#478be8", speed: 0.7, pulse: 0.8 },
  interrupted: { color: "#ce799c", speed: 0.3, pulse: 0.3 },
  offline: { color: "#697e9d", speed: 0.2, pulse: 0.2 },
  error: { color: "#c66550", speed: 0.1, pulse: 0.2 },
};
/** Orbit's own colours: Seven's green look, bright on the dark call screen; amber and red still mean waiting and trouble. */
const ORBIT_COLORS: Record<OrbState, string> = {
  idle: "#16a34a", connecting: "#facc15", listening: "#22e06b", "user-speaking": "#a3ff5c", thinking: "#2dd4bf",
  speaking: "#4dffa6", interrupted: "#84cc16", offline: "#697e9d", error: "#ef6a5a",
};
export function orbitColor(state: OrbState): string { return ORBIT_COLORS[state] ?? ORBIT_COLORS.idle; }
export function orbParams(state: OrbState, level: number, time: number) {
  const style = styles[state] ?? styles.idle;
  const intensity = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  const breath = (Math.sin((Number.isFinite(time) ? time : 0) * 1.4) + 1) / 2;
  return { color: style.color, radius: 0.16 + intensity * 0.14 + breath * style.pulse * 0.05, spin: style.speed * (0.9 + intensity * 0.5), particles: 64 + Math.round(intensity * 24) };
}
export interface CaptionLine { who: "user" | "bot"; text: string; open: boolean }
export function mergeCaption(lines: CaptionLine[], who: CaptionLine["who"], fragment: string): CaptionLine[] {
  const text = fragment.trim();
  if (!text) return lines;
  const result = lines.map((line) => ({ ...line }));
  const last = result.at(-1);
  if (last?.open && last.who === who) {
    const separator = /^[,.!?;:\u0964')]/u.test(text) || last.text.endsWith("(") ? "" : " ";
    last.text = `${last.text}${separator}${text}`.slice(-2000);
  } else result.push({ who, text, open: true });
  return result.slice(-6);
}
export function endTurn(lines: CaptionLine[]): CaptionLine[] { return lines.map((line) => ({ ...line, open: false })); }
