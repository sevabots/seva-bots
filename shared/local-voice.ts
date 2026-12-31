export const LOCAL_VOICE_URL = "http://127.0.0.1:8833";

export function localVoiceSelected(tts?: { provider?: string; baseUrl?: string; model?: string }): boolean {
  return tts?.provider === "chatterbox" && tts.model === "khalsa-local-voice";
}

export const LOCAL_VOICE_CONFIG = {
  tts: { provider: "chatterbox", baseUrl: LOCAL_VOICE_URL, model: "khalsa-local-voice", voice: "auto" },
} as const;
