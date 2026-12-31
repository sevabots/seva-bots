import { isAbsolute, relative } from "node:path";
import { toolWriteFrom } from "./live-build.ts";

interface Row { id: string; at: number; kind?: string; turnId?: string | null; tool?: unknown; ok?: unknown }

/** Paths a turn's edit and shell tools wrote outside the bot's own folder, where the folder's checkpoint diff sees nothing. A tool that failed wrote nothing. */
export function outsideWrites(rows: readonly Row[], turnId: string, cwd: string): string[] {
  const out = new Set<string>();
  for (const row of rows) {
    if (row.turnId !== turnId) continue;
    const write = toolWriteFrom(row, "", () => null);
    if (!write || write.ok === false || write.proposed) continue;
    for (const path of write.paths) {
      const inside = cwd !== "" && isAbsolute(path) && !relative(cwd, path).startsWith("..") && !isAbsolute(relative(cwd, path));
      if (isAbsolute(path) && !inside) out.add(path);
    }
  }
  return [...out];
}
