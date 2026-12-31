import type { MascotMaterial } from "../shared/bot-avatar.ts";
import { SINGH_BODY_IDS, CHIEF_SINGH_BODY, type SinghBodyId } from "../shared/singh-bodies.ts";
import { MAUS_COLOR_NAMES, type MausColor } from "../shared/wire.ts";

export const STARTER_COLORS: readonly MausColor[] = MAUS_COLOR_NAMES.filter((color) => color !== "silver" && color !== "chrome");
const ROTATION: readonly MausColor[] = ["green", "blue", "red", "orange", "purple", "cyan", "pink", "yellow", "teal", "coral"];

/** The colour of the bot made `index`-th when nothing else picks one. */
export const rotationColor = (index: number): MausColor => ROTATION[index % ROTATION.length]!;

/** New bots wear a Singh or Kaur sprite (the chief keeps its own), the least-worn one first. */
const NEW_BOT_SINGHS = SINGH_BODY_IDS.filter((id) => id !== CHIEF_SINGH_BODY);

/** A new bot's first look: the least-worn Singh/Kaur sprite, in a random colour no bot here wears yet when one is left. */
export function freshLook(
  bots: ReadonlyArray<{ color: MausColor; mascotBody?: string | null }>,
  random: () => number = Math.random,
): { color: MausColor; mascotBody: SinghBodyId } {
  const unworn = STARTER_COLORS.filter((color) => !bots.some((bot) => bot.color === color));
  const pool = unworn.length ? unworn : STARTER_COLORS;
  const worn = (id: string) => bots.filter((bot) => bot.mascotBody === id).length;
  const body = [...NEW_BOT_SINGHS].sort((a, b) => worn(a) - worn(b))[0]!;
  return { color: pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]!, mascotBody: body };
}

/** The finish a new bot wears when neither its template nor its request names one. */
export const NEW_BOT_FINISH: MascotMaterial = "matte";
