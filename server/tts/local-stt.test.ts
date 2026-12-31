import { expect, it, vi } from "vitest";
import { transcribeLocal } from "./local-stt.ts";
import { synthesizeChatterbox } from "./chatterbox.ts";
import { speechSource } from "../meetings/speech.ts";
import { LOCAL_VOICE_CONFIG } from "../../shared/local-voice.ts";

it("uploads local STT with only its configured credential and handles text-only meeting responses", async () => {
  const fetcher = vi.fn(async () => Response.json({ text: " ਸਤਿ " }));
  const source = speechSource({ ...LOCAL_VOICE_CONFIG, groq: { key: "secret" }, tts: { ...LOCAL_VOICE_CONFIG.tts, key: "secret" } }, {}, fetcher, {});
  expect(source.kind).toBe("chunks");
  if (source.kind !== "chunks") throw new Error("chunks required");
  expect(source.provider).toBe("local");
  expect(await source.transcribe(Buffer.from("audio"))).toEqual([{ w: "ਸਤਿ", s: 0, e: 0 }]);
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("http://127.0.0.1:8833/v1/audio/transcriptions");
  expect(init.headers).toEqual({ authorization: "Bearer secret" });
  expect((init.body as FormData).get("file")).toBeInstanceOf(Blob);
});

it("reports local failures without falling back to paid providers", async () => {
  await expect(transcribeLocal(new Uint8Array([1]), "audio/wav", "http://local", async () => new Response("", { status: 500 }))).rejects.toThrow("500");
});

it("sends Punjabi TTS as OpenAI-compatible WAV", async () => {
  const fetcher = vi.fn(async () => new Response("RIFF", { headers: { "content-type": "audio/wav" } }));
  vi.stubGlobal("fetch", fetcher);
  try {
    await synthesizeChatterbox("ਸਤਿ", "pa", LOCAL_VOICE_CONFIG.tts.baseUrl, LOCAL_VOICE_CONFIG.tts.model);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8833/v1/audio/speech");
    expect(JSON.parse(init.body as string)).toMatchObject({ input: "ਸਤਿ", voice: "pa", response_format: "wav" });
  } finally { vi.unstubAllGlobals(); }
});

for (const voice of ["pa", "en", "auto", "default"]) {
  it(`sends local STT language for ${voice}`, async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ text: "hi" }));
    await transcribeLocal(new Uint8Array([1]), "audio/wav", "http://local", fetcher, undefined, { voice });
    expect((fetcher.mock.calls[0][1]?.body as FormData).get("language")).toBe(voice === "pa" || voice === "en" ? voice : "auto");
    expect(fetcher.mock.calls[0][1]?.headers).toBeUndefined();
  });
}

it("sends the local TTS token when configured", async () => {
  const fetcher = vi.fn(async () => new Response("RIFF"));
  vi.stubGlobal("fetch", fetcher);
  try {
    await synthesizeChatterbox("hi", "en", "http://local", undefined, undefined, "voice-token");
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ authorization: "Bearer voice-token" });
  } finally { vi.unstubAllGlobals(); }
});
