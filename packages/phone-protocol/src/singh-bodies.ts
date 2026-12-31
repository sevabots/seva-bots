/** Our own characters (Singhs and Kaurs): animated sprite bodies (GIFs in public/singhs/<id>/), picked by the bot's mood state. */
export const SINGH_BODY_IDS = [
  "sujan_singh", "kirpa_singh", "gurmukh_singh", "gyan_singh", "parakh_singh", "azaad_singh", "dhyan_kaur", "seva_kaur",
] as const;
export type SinghBodyId = (typeof SINGH_BODY_IDS)[number];

export function isSinghBody(value: unknown): value is SinghBodyId {
  return typeof value === "string" && (SINGH_BODY_IDS as readonly string[]).includes(value);
}

const GIF_FOR_STATE: Record<string, string> = {
  working: "pet-running", searching: "pet-running",
  thinking: "pet-review", listening: "pet-review", curious: "pet-review", confused: "pet-review", suspicious: "pet-review",
  excited: "pet-jumping", happy: "pet-jumping", proud: "pet-jumping", surprised: "pet-jumping",
  sad: "pet-failed", angry: "pet-failed",
  sleeping: "pet-waiting", drowsy: "pet-waiting", bored: "pet-waiting",
  waking: "pet-waving", shy: "pet-waving",
};

/** Path of the animation for a state; idle when the state is unknown. */
export function singhSprite(id: SinghBodyId, state?: string | null): string {
  return `/singhs/${id}/${GIF_FOR_STATE[state ?? ""] ?? "pet-idle"}.gif`;
}

/** The body worn when nothing is chosen, or when a stored profile still names the old upstream cursor mascot. */
export const DEFAULT_SINGH_BODY: SinghBodyId = "gyan_singh";

/** The chief's own sprite. */
export const CHIEF_SINGH_BODY: SinghBodyId = "sujan_singh";
