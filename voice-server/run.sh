#!/bin/sh
# Starts the local Punjabi + English voice server on 127.0.0.1:8833 (loopback only; no auth).
cd "$(dirname "$0")"
export HF_HUB_OFFLINE="${HF_HUB_OFFLINE:-1}"
export KOKORO_MODEL="${KOKORO_MODEL:-$HOME/agentic_os/shared_tools/models/kokoro-v1.0.onnx}"
export KOKORO_VOICES="${KOKORO_VOICES:-$HOME/agentic_os/shared_tools/models/voices-v1.0.bin}"
exec .venv/bin/uvicorn app:app --host 127.0.0.1 --port 8833
