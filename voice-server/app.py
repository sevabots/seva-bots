import hmac
import os
import re
import threading
from contextlib import contextmanager
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from typing import Literal
import models

app = FastAPI(title="Seva Bots local voice")
model_lock = threading.Lock()
MAX_AUDIO = 12 * 1024 * 1024
# One request runs on a model, two more may wait for it, and the next is refused: a flood cannot pile up on a laptop.
model_slots = threading.BoundedSemaphore(3)


@app.middleware("http")
async def guard_request(request, call_next):
    token = os.getenv("VOICE_TOKEN", "")
    if token and not hmac.compare_digest(request.headers.get("authorization", "").encode(), f"Bearer {token}".encode()):
        return JSONResponse({"detail": "Unauthorized"}, status_code=401)
    length = request.headers.get("content-length")
    if length is not None:
        try:
            size = int(length)
        except ValueError:
            return JSONResponse({"detail": "Invalid Content-Length"}, status_code=400)
        if size < 0:
            return JSONResponse({"detail": "Invalid Content-Length"}, status_code=400)
        if size > MAX_AUDIO:
            return JSONResponse({"detail": "Request too large"}, status_code=413)
    return await call_next(request)


@contextmanager
def model_access():
    if not model_slots.acquire(blocking=False):
        raise HTTPException(429, "Voice model is busy")
    try:
        with model_lock:
            yield
    finally:
        model_slots.release()


class Speech(BaseModel):
    input: str = Field(min_length=1, max_length=10000)
    voice: Literal["pa", "en", "hi", "auto", "default"] = "auto"
    response_format: Literal["wav"] = "wav"


@app.get("/health")
def health():
    return {"status": "ok", "models": "lazy"}


@app.get("/v1/audio/voices")
def voices():
    return {"voices": [{"id": "auto", "name": "Automatic"}, {"id": "pa", "name": "Punjabi"}, {"id": "en", "name": "English"}, {"id": "hi", "name": "Hindi"}]}


@app.post("/v1/audio/speech")
def speech(request: Speech):
    voice = request.voice
    if voice in ("auto", "default"):
        voice = "pa" if re.search(r"[\u0a00-\u0a7f]", request.input) else "hi" if re.search(r"[\u0900-\u097f]", request.input) else "en"
    with model_access():
        audio = models.synthesize(request.input, voice)
    return Response(audio, media_type="audio/wav")


@app.post("/v1/audio/transcriptions")
def transcriptions(file: UploadFile = File(...), language: str = Form("auto")):
    if language not in ("pa", "en", "hi", "auto"):
        raise HTTPException(422, "language must be pa, en, hi or auto")
    audio = file.file.read(MAX_AUDIO + 1)
    if not audio or len(audio) > MAX_AUDIO:
        raise HTTPException(413 if audio else 400, "Audio must be nonempty and at most 12 MiB")
    try:
        with model_access():
            text = models.transcribe(audio, language)
    except models.InvalidAudio as error:
        raise HTTPException(400, "Invalid audio") from error
    return {"text": text}
