import pytest
from fastapi.testclient import TestClient
from app import app
import models

client = TestClient(app)


def test_health_does_not_load_models(monkeypatch):
    monkeypatch.setattr(models, "whisper", lambda: pytest.fail("loaded model"))
    assert client.get("/health").json()["status"] == "ok"


@pytest.mark.parametrize("text,voice,expected", [("ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ", "auto", "pa"), ("Hello", "auto", "en"), ("नमस्ते", "auto", "hi"), ("Hello", "pa", "pa"), ("ਸਤਿ", "en", "en")])
def test_speech(monkeypatch, text, voice, expected):
    calls = []
    monkeypatch.setattr(models, "synthesize", lambda text, voice: calls.append((text, voice)) or b"RIFFfake")
    response = client.post("/v1/audio/speech", json={"input": text, "voice": voice, "response_format": "wav", "model": "ignored"})
    assert response.content == b"RIFFfake"
    assert response.headers["content-type"] == "audio/wav"
    assert calls == [(text, expected)]


@pytest.mark.parametrize("language", ["pa", "en", "hi", "auto"])
def test_transcribe(monkeypatch, language):
    calls = []
    monkeypatch.setattr(models, "transcribe", lambda audio, lang: calls.append((audio, lang)) or "ਸਤਿ")
    response = client.post("/v1/audio/transcriptions", files={"file": ("clip.ogg", b"audio", "audio/ogg")}, data={"language": language, "response_format": "verbose_json"})
    assert response.json() == {"text": "ਸਤਿ"}
    assert calls == [(b"audio", language)]


def test_validation(monkeypatch):
    monkeypatch.setattr(models, "synthesize", lambda *args: pytest.fail("loaded model"))
    assert client.post("/v1/audio/speech", json={"input": "hi", "response_format": "mp3"}).status_code == 422
    assert client.post("/v1/audio/transcriptions", files={"file": ("x", b"")}).status_code == 400
    assert client.post("/v1/audio/transcriptions", files={"file": ("x", b"x")}, data={"language": "fr"}).status_code == 422


def test_voice_catalog():
    assert [v["id"] for v in client.get("/v1/audio/voices").json()["voices"]] == ["auto", "pa", "en", "hi"]


def test_undecodable_audio_is_a_400():
    response = client.post("/v1/audio/transcriptions", files={"file": ("a.wav", b"not audio", "audio/wav")}, data={"language": "pa"})
    assert response.status_code == 400


def test_a_model_failure_is_not_reported_as_bad_audio(monkeypatch):
    def broken(audio, language):
        raise ValueError("model input type")
    monkeypatch.setattr(models, "transcribe", broken)
    failing = TestClient(app, raise_server_exceptions=False)
    response = failing.post("/v1/audio/transcriptions", files={"file": ("a.wav", b"RIFF", "audio/wav")}, data={"language": "pa"})
    assert response.status_code == 500


def test_punjabi_stt_loads_audio_features_not_only_a_tokenizer(monkeypatch):
    import transformers
    loaded = []
    for cls in ("AutoFeatureExtractor", "AutoTokenizer", "AutoModelForCTC"):
        monkeypatch.setattr(transformers, cls, type(cls, (), {"from_pretrained": staticmethod(lambda name, c=cls: loaded.append(c) or _Eval())}))
    models.punjabi_stt.cache_clear()
    assert len(models.punjabi_stt()) == 3
    assert loaded[:3] == ["AutoFeatureExtractor", "AutoTokenizer", "AutoModelForCTC"]
    models.punjabi_stt.cache_clear()


class _Eval:
    def eval(self):
        return self

    def to(self, device):
        return self


def test_clean_ctc_drops_blank_tokens():
    from models import clean_ctc
    assert clean_ctc("<s>ਸ<s>ਤਿ<s> <s>ਸ੍ਰੀ<pad>  ਅਕਾਲ</s>") == "ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ"


def test_device_defaults_to_cpu(monkeypatch):
    from models import device
    monkeypatch.delenv("VOICE_DEVICE", raising=False)
    assert device() == "cpu"


def test_hindi_auto_transcription_uses_hindi_whisper(monkeypatch):
    from types import SimpleNamespace
    import faster_whisper.audio
    import numpy as np
    calls = []
    monkeypatch.setattr(faster_whisper.audio, "decode_audio", lambda *args, **kwargs: np.zeros(16000))

    class Recognizer:
        def transcribe(self, audio, **options):
            calls.append(options)
            return [SimpleNamespace(text=" नमस्ते ")], SimpleNamespace(all_language_probs=[("hi", 0.9), ("en", 0.05), ("pa", 0.05)])

    monkeypatch.setattr(models, "whisper", lambda: Recognizer())
    assert models.transcribe(b"fixture", "auto") == "नमस्ते"
    assert calls[-1]["language"] == "hi"


def test_hindi_speech_uses_the_multilingual_kokoro_voice(monkeypatch):
    import numpy as np
    calls = []

    class Synthesizer:
        def create(self, text, **options):
            calls.append((text, options))
            return np.zeros(240), 24000

    monkeypatch.setattr(models, "kokoro", lambda: Synthesizer())
    assert models.synthesize("नमस्ते", "hi").startswith(b"RIFF")
    assert calls == [("नमस्ते", {"voice": "hf_alpha", "speed": 1.0, "lang": "hi"})]


def test_rejects_oversized_content_length_before_multipart(monkeypatch):
    import starlette.requests
    monkeypatch.setattr(starlette.requests.Request, "form", lambda *a, **k: pytest.fail("parsed multipart"))
    response = client.post("/v1/audio/transcriptions", content=b"invalid", headers={"content-length": str(12 * 1024 * 1024 + 1), "content-type": "multipart/form-data"})
    assert response.status_code == 413


def test_shared_token(monkeypatch):
    monkeypatch.setenv("VOICE_TOKEN", "test-secret")
    monkeypatch.setattr(models, "synthesize", lambda *a: b"RIFF")
    for header in ({}, {"authorization": "Bearer wrong"}):
        assert client.post("/v1/audio/speech", json={"input": "hi"}, headers=header).status_code == 401
    assert client.post("/v1/audio/speech", json={"input": "hi"}, headers={"authorization": "Bearer test-secret"}).status_code == 200


def test_model_queue_allows_two_waiters_and_rejects_third(monkeypatch):
    import app as voice_app
    import concurrent.futures
    import threading
    entered = threading.Event()
    release = threading.Event()
    def synthesize(*args):
        entered.set()
        assert release.wait(5)
        return b"RIFF"
    monkeypatch.setattr(models, "synthesize", synthesize)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        active = executor.submit(client.post, "/v1/audio/speech", json={"input": "hi"})
        assert entered.wait(5)
        assert voice_app.model_slots.acquire(blocking=False)
        assert voice_app.model_slots.acquire(blocking=False)
        try:
            assert client.post("/v1/audio/speech", json={"input": "hi"}).status_code == 429
        finally:
            voice_app.model_slots.release()
            voice_app.model_slots.release()
            release.set()
        assert active.result().status_code == 200


def test_decoded_audio_duration_cap_precedes_model_load(monkeypatch):
    import sys
    import types
    monkeypatch.setitem(sys.modules, "torch", types.ModuleType("torch"))
    decoder = types.ModuleType("faster_whisper.audio")
    decoder.decode_audio = lambda *a, **k: range(120 * 16000 + 1)
    monkeypatch.setitem(sys.modules, "faster_whisper.audio", decoder)
    monkeypatch.setattr(models, "whisper", lambda: pytest.fail("loaded model"))
    monkeypatch.setattr(models, "punjabi_stt", lambda: pytest.fail("loaded model"))
    with pytest.raises(models.InvalidAudio, match="120 seconds"):
        models.transcribe(b"encoded", "auto")
