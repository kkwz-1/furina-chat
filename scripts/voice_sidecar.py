"""Loopback-only realtime VAD + faster-whisper sidecar for Furina.

The Electron main process owns this process and streams PCM16 mono 16 kHz
binary WebSocket frames. Only structured lifecycle/transcription events are
returned; microphone audio is never written to disk.
"""

from __future__ import annotations

import argparse
import asyncio
from collections import deque
from dataclasses import dataclass, field
from importlib.metadata import PackageNotFoundError, version
import json
import os
import secrets
import sys
import time
from typing import Any
from urllib.parse import parse_qs, urlparse

SAMPLE_RATE = 16_000
VAD_WINDOW_SAMPLES = 512
PRE_ROLL_MS = 300
REOPEN_GRACE_MS = 300


def emit_stdout(value: dict[str, Any]) -> None:
    print(json.dumps(value, ensure_ascii=False), flush=True)


def now_ms() -> int:
    return int(time.time() * 1000)


@dataclass
class Utterance:
    id: str
    revision: int = 0
    samples: list[Any] = field(default_factory=list)
    started_at: int = field(default_factory=now_ms)
    finalize_task: asyncio.Task[None] | None = None


class VoiceSession:
    def __init__(
        self,
        websocket: Any,
        model: Any,
        vad_model: Any,
        vad_iterator_type: Any,
        args: argparse.Namespace,
    ) -> None:
        import numpy as np

        self.np = np
        self.websocket = websocket
        self.model = model
        self.args = args
        self.vad = vad_iterator_type(
            vad_model,
            sampling_rate=SAMPLE_RATE,
            min_silence_duration_ms=args.min_silence_ms,
        )
        pre_roll_chunks = max(
            1,
            round((PRE_ROLL_MS / 1000) * SAMPLE_RATE / VAD_WINDOW_SAMPLES),
        )
        self.pre_roll: deque[Any] = deque(maxlen=pre_roll_chunks)
        self.pending = np.empty(0, dtype=np.float32)
        self.current: Utterance | None = None
        self.reopenable: Utterance | None = None
        self.cancelled: set[str] = set()
        self.transcription_lock = asyncio.Lock()
        self.closed = False

    async def send(self, value: dict[str, Any]) -> None:
        if self.closed:
            return
        await self.websocket.send(json.dumps(value, ensure_ascii=False))

    async def consume_pcm(self, payload: bytes) -> None:
        if not payload or len(payload) % 2:
            return
        pcm = self.np.frombuffer(payload, dtype="<i2").astype(self.np.float32)
        pcm /= 32768.0
        self.pending = self.np.concatenate((self.pending, pcm))
        while len(self.pending) >= VAD_WINDOW_SAMPLES:
            window = self.pending[:VAD_WINDOW_SAMPLES]
            self.pending = self.pending[VAD_WINDOW_SAMPLES:]
            await self.consume_window(window)

    async def consume_window(self, window: Any) -> None:
        import torch

        event = self.vad(torch.from_numpy(window), return_seconds=False)
        self.pre_roll.append(window.copy())

        if event and "start" in event:
            await self.start_speech()
        if self.current is not None:
            self.current.samples.append(window.copy())
            duration_ms = (
                sum(len(chunk) for chunk in self.current.samples)
                * 1000
                / SAMPLE_RATE
            )
            if duration_ms >= self.args.max_speech_ms:
                await self.stop_speech()
                self.vad.reset_states()
                return
        if event and "end" in event and self.current is not None:
            await self.stop_speech()

    async def start_speech(self) -> None:
        if self.current is not None:
            return
        if (
            self.reopenable is not None
            and self.reopenable.finalize_task is not None
            and not self.reopenable.finalize_task.done()
        ):
            utterance = self.reopenable
            utterance.finalize_task.cancel()
            utterance.finalize_task = None
            utterance.revision += 1
            self.reopenable = None
        else:
            utterance = Utterance(id=f"utterance_{secrets.token_hex(8)}")
            utterance.samples.extend(
                chunk.copy() for chunk in list(self.pre_roll)[:-1]
            )
        self.current = utterance
        await self.send(
            {
                "type": "speech.started",
                "utteranceId": utterance.id,
                "revision": utterance.revision,
                "at": now_ms(),
            }
        )

    async def stop_speech(self) -> None:
        utterance = self.current
        if utterance is None:
            return
        self.current = None
        await self.send(
            {
                "type": "speech.stopped",
                "utteranceId": utterance.id,
                "revision": utterance.revision,
                "at": now_ms(),
                "segmentationMs": self.args.min_silence_ms,
            }
        )
        self.reopenable = utterance
        utterance.finalize_task = asyncio.create_task(
            self.finalize_after_grace(utterance)
        )

    async def finalize_after_grace(self, utterance: Utterance) -> None:
        should_clear = True
        try:
            await asyncio.sleep(REOPEN_GRACE_MS / 1000)
            if self.reopenable is utterance:
                self.reopenable = None
            sample_count = sum(len(chunk) for chunk in utterance.samples)
            duration_ms = sample_count * 1000 / SAMPLE_RATE
            if duration_ms < self.args.min_speech_ms:
                return
            if utterance.id in self.cancelled:
                return
            audio = self.np.concatenate(utterance.samples)
            async with self.transcription_lock:
                text, language = await asyncio.to_thread(
                    self.transcribe,
                    audio,
                )
            if utterance.id in self.cancelled or self.closed:
                return
            await self.send(
                {
                    "type": "transcription.completed",
                    "utteranceId": utterance.id,
                    "revision": utterance.revision,
                    "at": now_ms(),
                    "text": text,
                    "language": language,
                }
            )
        except asyncio.CancelledError:
            if self.current is utterance:
                should_clear = False
            return
        finally:
            if should_clear:
                utterance.samples.clear()

    def transcribe(self, audio: Any) -> tuple[str, str | None]:
        language = None if self.args.language == "auto" else self.args.language
        segments, info = self.model.transcribe(
            audio,
            language=language,
            beam_size=1,
            condition_on_previous_text=False,
            vad_filter=False,
        )
        text = "".join(segment.text for segment in segments).strip()
        return text, getattr(info, "language", language)

    async def cancel(self, utterance_id: str) -> None:
        self.cancelled.add(utterance_id)
        if self.current and self.current.id == utterance_id:
            self.current.samples.clear()
            self.current = None
            self.vad.reset_states()
        if self.reopenable and self.reopenable.id == utterance_id:
            if self.reopenable.finalize_task:
                self.reopenable.finalize_task.cancel()
            self.reopenable.samples.clear()
            self.reopenable = None

    async def close(self) -> None:
        self.closed = True
        if self.current:
            self.current.samples.clear()
        if self.reopenable and self.reopenable.finalize_task:
            self.reopenable.finalize_task.cancel()
        self.pending = self.np.empty(0, dtype=self.np.float32)
        self.pre_roll.clear()
        self.cancelled.clear()


def resolve_device(device: str, compute_type: str) -> tuple[str, str]:
    if device != "auto":
        if compute_type == "auto":
            return device, "int8_float16" if device == "cuda" else "int8"
        return device, compute_type
    try:
        import ctranslate2

        has_cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        has_cuda = False
    resolved = "cuda" if has_cuda else "cpu"
    if compute_type != "auto":
        return resolved, compute_type
    return resolved, "int8_float16" if has_cuda else "int8"


def package_version(distribution: str) -> str:
    try:
        return version(distribution)
    except PackageNotFoundError:
        return "unknown"


def run_probe(args: argparse.Namespace) -> int:
    if sys.version_info < (3, 9):
        emit_stdout({"type": "probe.result", "ok": False, "stage": "python"})
        return 1

    try:
        import numpy as np
        from faster_whisper import WhisperModel
        from silero_vad import load_silero_vad
    except ImportError:
        emit_stdout(
            {"type": "probe.result", "ok": False, "stage": "dependencies"}
        )
        return 1

    device, compute_type = resolve_device(args.device, args.compute_type)
    if args.device == "cuda" and device != "cuda":
        emit_stdout(
            {"type": "probe.result", "ok": False, "stage": "accelerator"}
        )
        return 1

    try:
        model = WhisperModel(
            args.model,
            device=device,
            compute_type=compute_type,
            local_files_only=True,
        )
        # Iterating the generator forces CTranslate2 to execute on the selected
        # accelerator instead of merely validating constructor arguments.
        segments, _ = model.transcribe(
            np.zeros(SAMPLE_RATE, dtype=np.float32),
            language=None if args.language == "auto" else args.language,
            beam_size=1,
            condition_on_previous_text=False,
            vad_filter=False,
        )
        list(segments)
    except Exception:
        emit_stdout(
            {
                "type": "probe.result",
                "ok": False,
                "stage": "accelerator" if device == "cuda" else "model",
            }
        )
        return 1

    try:
        load_silero_vad(onnx=True)
    except Exception:
        emit_stdout(
            {"type": "probe.result", "ok": False, "stage": "dependencies"}
        )
        return 1

    emit_stdout(
        {
            "type": "probe.result",
            "ok": True,
            "pythonVersion": ".".join(map(str, sys.version_info[:3])),
            "fasterWhisperVersion": package_version("faster-whisper"),
            "sileroVadVersion": package_version("silero-vad"),
            "device": device,
            "computeType": compute_type,
        }
    )
    return 0


async def run(args: argparse.Namespace) -> None:
    try:
        from faster_whisper import WhisperModel
        from silero_vad import VADIterator, load_silero_vad
        import websockets
    except ImportError as error:
        print(
            f"Missing voice dependency: {error}. "
            "Install scripts/voice_requirements.txt.",
            file=sys.stderr,
            flush=True,
        )
        raise

    device, compute_type = resolve_device(args.device, args.compute_type)
    model = WhisperModel(
        args.model,
        device=device,
        compute_type=compute_type,
        local_files_only=True,
    )
    vad_model = load_silero_vad(onnx=True)
    token = os.environ.get("FURINA_VOICE_TOKEN", "")
    if not token:
        raise RuntimeError("FURINA_VOICE_TOKEN is required")
    stop_event = asyncio.Event()

    async def handler(websocket: Any, path: str | None = None) -> None:
        request_path = path
        if request_path is None:
            request = getattr(websocket, "request", None)
            request_path = getattr(request, "path", None)
        parsed = urlparse(request_path or "")
        supplied = parse_qs(parsed.query).get("token", [""])[0]
        if parsed.path != "/voice" or not secrets.compare_digest(supplied, token):
            await websocket.close(code=1008, reason="forbidden")
            return

        session = VoiceSession(
            websocket,
            model,
            vad_model,
            VADIterator,
            args,
        )
        await session.send(
            {
                "type": "session.ready",
                "utteranceId": "",
                "revision": 0,
                "at": now_ms(),
            }
        )
        try:
            async for message in websocket:
                if isinstance(message, bytes):
                    await session.consume_pcm(message)
                    continue
                try:
                    command = json.loads(message)
                except json.JSONDecodeError:
                    continue
                if command.get("type") == "cancel":
                    await session.cancel(str(command.get("utterance_id", "")))
                elif command.get("type") == "shutdown":
                    stop_event.set()
                    break
        finally:
            await session.close()

    async with websockets.serve(
        handler,
        "127.0.0.1",
        args.port,
        max_size=128 * 1024,
    ) as server:
        sockets = server.sockets or []
        port = int(sockets[0].getsockname()[1])
        emit_stdout({"type": "ready", "port": port})
        await stop_event.wait()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--probe", action="store_true")
    parser.add_argument("--model", required=True)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument(
        "--compute-type",
        choices=("auto", "int8", "int8_float16", "float16"),
        default="auto",
    )
    parser.add_argument("--language", default="zh")
    parser.add_argument("--min-silence-ms", type=int, default=600)
    parser.add_argument("--min-speech-ms", type=int, default=384)
    parser.add_argument("--max-speech-ms", type=int, default=30_000)
    parser.add_argument("--port", type=int, default=0)
    return parser.parse_args()


if __name__ == "__main__":
    parsed_args = parse_args()
    if parsed_args.probe:
        raise SystemExit(run_probe(parsed_args))
    try:
        asyncio.run(run(parsed_args))
    except KeyboardInterrupt:
        pass
