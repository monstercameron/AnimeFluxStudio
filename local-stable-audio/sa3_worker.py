"""Local Stable Audio 3 Medium CUDA worker for Anime Bones Studio.

Runs a lightweight localhost HTTP server that keeps `stabilityai/stable-audio-3-medium`
warm in VRAM across SFX/music requests so subsequent generations finish in ~1-2s,
and automatically unloads the model after an idle period.
"""

from __future__ import annotations

import argparse
import gc
import json
import os
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

# Inject cloned Stability-AI/stable-audio-3 repo before importing it.
THIS_DIR = Path(__file__).resolve().parent
REPO_DIR = THIS_DIR / "repo"
if REPO_DIR.is_dir() and str(REPO_DIR) not in sys.path:
    sys.path.insert(0, str(REPO_DIR))

# Where the model snapshot lives: HF_HUB_CACHE if set (the studio passes it), otherwise a folder beside this file.
DEFAULT_HUB_DIR = Path(os.environ.get("HF_HUB_CACHE") or (THIS_DIR / "models" / "hub"))
os.environ.setdefault("HF_HUB_CACHE", str(DEFAULT_HUB_DIR))
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")


def resolve_local_snapshot(hub_dir: Path) -> Path:
    model_dir = hub_dir / "models--stabilityai--stable-audio-3-medium"
    refs_main = model_dir / "refs" / "main"
    snapshots_dir = model_dir / "snapshots"
    if refs_main.is_file():
        rev = refs_main.read_text(encoding="utf-8").strip()
        cand = snapshots_dir / rev
        if (cand / "model.safetensors").is_file() and (cand / "model_config.json").is_file():
            return cand
    if snapshots_dir.is_dir():
        for child in sorted(snapshots_dir.iterdir()):
            if (child / "model.safetensors").is_file() and (child / "model_config.json").is_file():
                return child
    raise FileNotFoundError(
        f"Stable Audio 3 Medium snapshot not found under {model_dir}"
    )


class StableAudioService:
    def __init__(self, snapshot_dir: Path, idle_unload_sec: int = 900) -> None:
        self.snapshot_dir = snapshot_dir
        self.idle_unload_sec = idle_unload_sec
        self._lock = threading.Lock()
        self._model: Any = None
        self._sample_rate: int = 44100
        self._device: str = "cuda"
        self._last_used: float = 0.0
        self._loading: bool = False

    def status(self) -> dict[str, Any]:
        return {
            "ok": True,
            "loaded": self._model is not None,
            "loading": self._loading,
            "device": self._device,
            "sampleRate": self._sample_rate,
            "model": "stabilityai/stable-audio-3-medium",
            "snapshotDir": str(self.snapshot_dir),
        }

    def _ensure_loaded_locked(self) -> Any:
        if self._model is not None:
            self._last_used = time.monotonic()
            return self._model

        self._loading = True
        try:
            t0 = time.monotonic()
            import torch
            from stable_audio_3.loading_utils import load_diffusion_cond
            from stable_audio_3.model import StableAudioModel

            device = "cuda" if torch.cuda.is_available() else "cpu"
            model_half = device == "cuda"
            self._device = device

            config_path = self.snapshot_dir / "model_config.json"
            ckpt_path = self.snapshot_dir / "model.safetensors"
            with open(config_path, "r", encoding="utf-8") as f:
                model_config = json.load(f)

            self._sample_rate = int(model_config.get("sample_rate", 44100))
            print(
                f"[sa3-worker] Loading Stable Audio 3 Medium on {device} (fp16={model_half}) from {self.snapshot_dir}...",
                flush=True,
            )
            cond_model = load_diffusion_cond(
                model_config,
                str(ckpt_path),
                device=device,
                model_half=model_half,
            )
            cond_model.use_lora = False
            cond_model.lora_names = []
            self._model = StableAudioModel(cond_model, model_config, device, model_half)
            self._last_used = time.monotonic()
            elapsed = time.monotonic() - t0
            print(f"[sa3-worker] Model loaded in {elapsed:.2f}s.", flush=True)
            return self._model
        finally:
            self._loading = False

    def unload(self) -> None:
        with self._lock:
            if self._model is None:
                return
            self._model = None
            gc.collect()
            try:
                import torch
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
            print("[sa3-worker] Model unloaded from VRAM.", flush=True)

    def maybe_idle_unload(self) -> None:
        if self.idle_unload_sec <= 0:
            return
        if self._model is not None and (time.monotonic() - self._last_used) > self.idle_unload_sec:
            self.unload()

    def generate(
        self,
        *,
        prompt: str,
        output_path: str,
        duration_sec: float = 4.0,
        negative_prompt: str | None = None,
        steps: int = 8,
        cfg_scale: float = 1.0,
        seed: int = -1,
    ) -> dict[str, Any]:
        with self._lock:
            t0 = time.monotonic()
            model = self._ensure_loaded_locked()

            import numpy as np
            import soundfile as sf
            import torch

            dur = max(0.5, min(60.0, float(duration_sec)))
            step_count = max(4, min(50, int(steps)))
            cfg = max(0.0, min(15.0, float(cfg_scale)))
            use_seed = int(seed) if seed is not None and seed >= 0 else secrets.randbits(31)

            print(
                f"[sa3-worker] Generating dur={dur:.2f}s steps={step_count} cfg={cfg:.2f} seed={use_seed}: {prompt[:80]!r}",
                flush=True,
            )

            gen_kwargs: dict[str, Any] = {
                "prompt": prompt,
                "duration": dur,
                "steps": step_count,
                "cfg_scale": cfg,
                "seed": use_seed,
                "truncate_output_to_duration": True,
            }
            if negative_prompt and negative_prompt.strip():
                gen_kwargs["negative_prompt"] = negative_prompt.strip()
                if cfg <= 1.0:
                    gen_kwargs["cfg_scale"] = 3.0

            audio = model.generate(**gen_kwargs)
            self._last_used = time.monotonic()

            # audio shape is [batch, channels, samples] or [channels, samples]
            if audio.ndim == 3:
                audio = audio[0]
            audio = audio.to(torch.float32)
            peak = float(torch.max(torch.abs(audio)).item())
            if peak > 1e-6:
                audio = audio / peak * 0.98
            audio = audio.clamp(-1.0, 1.0).cpu().numpy()

            # soundfile expects [samples, channels]
            if audio.ndim == 2:
                audio_t = audio.T
                channels = audio.shape[0]
                samples = audio.shape[1]
            else:
                audio_t = audio
                channels = 1
                samples = audio.shape[0]

            out_file = Path(output_path)
            out_file.parent.mkdir(parents=True, exist_ok=True)
            recipe = {
                "schema": "anime-studio/audio-generation/v1", "provider": "stable-audio-3",
                "model": "stabilityai/stable-audio-3-medium", "revision": self.snapshot_dir.name,
                "prompt": prompt, "negativePrompt": gen_kwargs.get("negative_prompt", ""),
                "durationSec": dur, "steps": step_count, "cfgScale": gen_kwargs["cfg_scale"], "seed": use_seed,
            }
            with sf.SoundFile(str(out_file), mode="w", samplerate=self._sample_rate,
                              channels=channels, subtype="PCM_16", format="WAV") as output:
                output.comment = json.dumps(recipe, ensure_ascii=False)
                output.write(audio_t)

            actual_dur = round(samples / float(self._sample_rate), 3)
            elapsed_ms = int((time.monotonic() - t0) * 1000)
            print(
                f"[sa3-worker] Saved {out_file.name} ({actual_dur:.2f}s, {channels}ch, {self._sample_rate}Hz) in {elapsed_ms}ms",
                flush=True,
            )
            return {
                "ok": True,
                "outputPath": str(out_file),
                "durationSec": actual_dur,
                "sampleRate": self._sample_rate,
                "channels": channels,
                "seed": use_seed,
                "elapsedMs": elapsed_ms,
            }


# Host names this worker answers to. Add more (comma-separated) in SA3_ALLOWED_HOSTS if it runs on another machine.
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"} | {
    h.strip().lower() for h in os.environ.get("SA3_ALLOWED_HOSTS", "").split(",") if h.strip()
}


def make_handler(service: StableAudioService):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _local_only(self) -> bool:
            """Refuses requests that a web page could send: the worker writes files, so only the studio may call it.

            A page on another site can post to 127.0.0.1 without asking first if the body is "simple" (text/plain),
            and a page whose name is re-pointed at 127.0.0.1 looks same-origin to the browser. The Host header,
            the Origin header and the content type tell those apart from the studio's own calls.
            """
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
            if host not in LOCAL_HOSTS:
                self._send_json(403, {"ok": False, "error": "This worker only answers on localhost."})
                return False
            origin = self.headers.get("Origin")
            if origin:
                origin_host = origin.split("://", 1)[-1].rsplit(":", 1)[0].strip("[]").lower()
                if origin_host not in LOCAL_HOSTS:
                    self._send_json(403, {"ok": False, "error": "Requests from web pages are refused."})
                    return False
            return True

        def do_GET(self) -> None:
            if not self._local_only():
                return
            if self.path == "/health":
                self._send_json(200, service.status())
                return
            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self) -> None:
            if not self._local_only():
                return
            if (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower() != "application/json":
                self._send_json(415, {"ok": False, "error": "Send the request as application/json."})
                return
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            try:
                data = json.loads(raw.decode("utf-8")) if raw else {}
            except Exception as exc:
                self._send_json(400, {"ok": False, "error": f"Invalid JSON: {exc}"})
                return

            if self.path == "/unload":
                service.unload()
                self._send_json(200, {"ok": True})
                return

            if self.path == "/generate":
                prompt = str(data.get("prompt", "")).strip()
                output_path = str(data.get("outputPath", "")).strip()
                if not prompt or not output_path:
                    self._send_json(400, {"ok": False, "error": "prompt and outputPath are required"})
                    return
                if Path(output_path).suffix.lower() != ".wav":
                    self._send_json(400, {"ok": False, "error": "outputPath must be a .wav file"})
                    return
                if data.get("expectedRevision") and data["expectedRevision"] != service.snapshot_dir.name:
                    self._send_json(409, {"ok": False, "error": "The installed model revision differs from the source recording."})
                    return
                try:
                    result = service.generate(
                        prompt=prompt,
                        output_path=output_path,
                        duration_sec=float(data.get("durationSec", 4.0)),
                        negative_prompt=data.get("negativePrompt"),
                        steps=int(data.get("steps", 8)),
                        cfg_scale=float(data.get("cfgScale", 1.0)),
                        seed=int(data.get("seed", -1)),
                    )
                    self._send_json(200, result)
                except Exception as exc:
                    import traceback
                    traceback.print_exc()
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            self._send_json(404, {"ok": False, "error": "Not found"})

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description="Stable Audio 3 local worker")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=7864)
    parser.add_argument("--idle-unload-sec", type=int, default=900)
    args = parser.parse_args()

    snapshot = resolve_local_snapshot(DEFAULT_HUB_DIR)
    service = StableAudioService(snapshot, idle_unload_sec=args.idle_unload_sec)

    def idle_reaper() -> None:
        while True:
            time.sleep(30)
            service.maybe_idle_unload()

    threading.Thread(target=idle_reaper, daemon=True).start()

    server = ThreadingHTTPServer((args.host, args.port), make_handler(service))
    print(f"[sa3-worker] Listening on http://{args.host}:{args.port} (snapshot={snapshot})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
