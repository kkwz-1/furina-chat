---
status: accepted
---

# Replace local Python voice sidecars with optional HTTP speech and a single audio host

We retire the local Python TTS subprocesses (GPT-SoVITS, Genie-TTS) and local always-on STT sidecar (Silero VAD + faster-whisper) in favor of optional, default-off OpenAI-compatible HTTP endpoints (`/audio/speech` for TTS and push-to-talk `/audio/transcriptions` for STT). All audio capture and playback live exclusively in the always-resident main window, which reports playback state directly and forwards lightweight scalar mouth-open values to the mascot window for lip-sync.

## Considered Options

- **Keep local Python TTS/STT sidecars**: rejected due to high local inference latency, heavy GPU/Python setup friction, subprocess lifecycle leaks, and large maintenance surface.
- **Remove all speech I/O permanently**: rejected so users can still opt into fast cloud or self-hosted HTTP speech APIs (including cloned Furina voices) with near-zero host complexity.

## Consequences

- `docs/PRIVACY_AND_MIGRATION.md` must document optional user-configured HTTP STT/TTS endpoints as explicit opt-in network destinations (off by default).
- When TTS is disabled or unconfigured, the mascot relies on expression state and lightweight text-stream animations with zero audio overhead.
