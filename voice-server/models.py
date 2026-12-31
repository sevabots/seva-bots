import io
import os
import re
from functools import lru_cache


class InvalidAudio(ValueError):
    pass


def device():
    # CPU by default: on an M-series Mac with 16 GB, w2v-bert-punjabi measured 9.6 s on CPU vs 38 s on MPS for a 5 s clip.
    import torch
    wanted = os.getenv("VOICE_DEVICE", "cpu")
    return "mps" if wanted == "mps" and torch.backends.mps.is_available() else "cpu"


PUNJABI_STT_MODELS = {
    "accurate": ("kdcyberdude/w2v-bert-punjabi", "Harveenchadha/vakyansh-wav2vec2-punjabi-pam-10"),
    "fast": ("Harveenchadha/vakyansh-wav2vec2-punjabi-pam-10", "kdcyberdude/w2v-bert-punjabi"),
}
_CTC_SPECIAL = re.compile(r"</?s>|<pad>|<unk>|\[PAD\]|\[UNK\]")


def clean_ctc(text):
    return re.sub(r"\s+", " ", _CTC_SPECIAL.sub("", text)).strip()


@lru_cache
def whisper():
    from faster_whisper import WhisperModel
    return WhisperModel(os.getenv("WHISPER_MODEL", "small"), device="cpu", compute_type="int8")


@lru_cache
def punjabi_stt():
    from transformers import AutoFeatureExtractor, AutoModelForCTC, AutoTokenizer
    names = PUNJABI_STT_MODELS.get(os.getenv("PA_STT_MODEL", "accurate"), PUNJABI_STT_MODELS["accurate"])
    for name in names:
        try:
            return (AutoFeatureExtractor.from_pretrained(name), AutoTokenizer.from_pretrained(name),
                    AutoModelForCTC.from_pretrained(name).to(device()).eval())
        except OSError:
            if name == names[-1]:
                raise


def transcribe(data, language):
    import torch
    from faster_whisper.audio import decode_audio
    try:
        audio = decode_audio(io.BytesIO(data), sampling_rate=16000)
    except Exception as error:
        raise InvalidAudio(str(error)) from error
    if len(audio) > 120 * 16000:
        raise InvalidAudio("Audio exceeds 120 seconds")
    if language == "auto":
        _, info = whisper().transcribe(audio, language=None, beam_size=1)
        probabilities = dict(info.all_language_probs or [])
        language = "hi" if probabilities.get("hi", 0) > max(probabilities.get("en", 0), probabilities.get("pa", 0)) else "en" if probabilities.get("en", 0) >= 0.5 else "pa"
    if language == "pa":
        features, tokenizer, model = punjabi_stt()
        with torch.inference_mode():
            ids = model(**features(audio, sampling_rate=16000, return_tensors="pt").to(model.device)).logits.argmax(-1).cpu()
        return clean_ctc(tokenizer.batch_decode(ids)[0])
    segments, _ = whisper().transcribe(audio, language=language, beam_size=1, condition_on_previous_text=False)
    return " ".join(segment.text.strip() for segment in segments).strip()


@lru_cache
def punjabi_tts():
    from transformers import AutoTokenizer, VitsModel
    name = "facebook/mms-tts-pan"
    return AutoTokenizer.from_pretrained(name), VitsModel.from_pretrained(name).eval()


@lru_cache
def kokoro():
    from kokoro_onnx import Kokoro
    return Kokoro(os.environ["KOKORO_MODEL"], os.environ["KOKORO_VOICES"])


def synthesize(text, voice):
    import soundfile as sf
    import torch
    if voice == "pa":
        tokenizer, model = punjabi_tts()
        with torch.inference_mode():
            samples = model(**tokenizer(text, return_tensors="pt")).waveform.squeeze().cpu().numpy()
        rate = model.config.sampling_rate
    else:
        samples, rate = kokoro().create(text, voice="hf_alpha" if voice == "hi" else "af_sarah", speed=1.0, lang="hi" if voice == "hi" else "en-us")
    output = io.BytesIO()
    sf.write(output, samples, rate, format="WAV", subtype="PCM_16")
    return output.getvalue()
