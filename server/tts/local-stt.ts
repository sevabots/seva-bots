import { apiRoot } from "./chatterbox.ts";

export async function transcribeLocal(audio: Uint8Array, mime: string, baseUrl: string, fetchImpl: typeof fetch = fetch, signal?: AbortSignal, options: { voice?: string; key?: string } = {}): Promise<string> {
  const body = new FormData();
  body.append("file", new Blob([new Uint8Array(audio)], { type: mime }), "speech.wav");
  body.append("language", options.voice === "pa" || options.voice === "en" ? options.voice : "auto");
  const response = await fetchImpl(`${apiRoot(baseUrl)}/audio/transcriptions`, {
    method: "POST", ...(options.key?.trim() ? { headers: { authorization: `Bearer ${options.key.trim()}` } } : {}), redirect: "error", body, signal: signal ?? AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Local transcription failed (${response.status})`);
  const result = await response.json() as { text?: unknown };
  if (typeof result.text !== "string") throw new Error("Local transcription returned no text");
  return result.text.trim();
}
