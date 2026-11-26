"""Explicit bootstrap helper for Furina's external voice runtime."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version
import json
import os
from pathlib import Path
import subprocess
import sys
from typing import Any


def distribution_version(name: str) -> str:
    try:
        return version(name)
    except PackageNotFoundError:
        return "unknown"


def download_model(alias: str, destination: Path) -> Path:
    model_file = destination / "model.bin"
    if model_file.is_file():
        return destination
    destination.mkdir(parents=True, exist_ok=True)
    from faster_whisper.utils import download_model as fetch_model

    fetched = fetch_model(alias, output_dir=str(destination))
    resolved = Path(fetched) if fetched else destination
    if not (resolved / "model.bin").is_file():
        raise RuntimeError("downloaded model is incomplete")
    return resolved.resolve()


def parse_probe(stdout: str) -> dict[str, Any] | None:
    for line in reversed(stdout.splitlines()):
        try:
            value = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict) and value.get("type") == "probe.result":
            return value
    return None


def probe(
    sidecar: Path,
    model_path: Path,
    device: str,
    compute_type: str,
) -> bool:
    try:
        result = subprocess.run(
            [
                sys.executable,
                str(sidecar),
                "--probe",
                "--model",
                str(model_path),
                "--device",
                device,
                "--compute-type",
                compute_type,
                "--language",
                "zh",
            ],
            check=False,
            capture_output=True,
            text=True,
            timeout=300,
            shell=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    value = parse_probe(result.stdout)
    return result.returncode == 0 and value is not None and value.get("ok") is True


def write_manifest(
    runtime_root: Path,
    model_path: Path,
    device: str,
    compute_type: str,
) -> None:
    manifest = {
        "schemaVersion": 1,
        "pythonPath": str(Path(sys.executable).resolve()),
        "modelPath": str(model_path.resolve()),
        "device": device,
        "computeType": compute_type,
        "installedAt": datetime.now(timezone.utc).isoformat().replace(
            "+00:00", "Z"
        ),
        "versions": {
            "fasterWhisper": distribution_version("faster-whisper"),
            "sileroVad": distribution_version("silero-vad"),
            "torch": distribution_version("torch"),
            "websockets": distribution_version("websockets"),
        },
    }
    temporary_path = runtime_root / f"runtime.json.{os.getpid()}.tmp"
    final_path = runtime_root / "runtime.json"
    temporary_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temporary_path, final_path)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--runtime-root", type=Path, required=True)
    parser.add_argument("--sidecar", type=Path, required=True)
    parser.add_argument("--model", choices=("turbo",), default="turbo")
    parser.add_argument("--force-cpu", action="store_true")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    runtime_root = args.runtime_root.resolve()
    runtime_root.mkdir(parents=True, exist_ok=True)
    model_path = download_model(
        args.model,
        runtime_root / "models" / f"faster-whisper-{args.model}",
    )

    device = "cpu"
    compute_type = "int8"
    if not args.force_cpu and probe(
        args.sidecar, model_path, "cuda", "int8_float16"
    ):
        device = "cuda"
        compute_type = "int8_float16"
        print("CUDA int8_float16 probe succeeded.")
    else:
        if not args.force_cpu:
            print("CUDA probe failed; validating CPU int8 fallback.")
        if not probe(args.sidecar, model_path, "cpu", "int8"):
            print("Local voice model probe failed.", file=sys.stderr)
            return 1

    write_manifest(runtime_root, model_path, device, compute_type)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
