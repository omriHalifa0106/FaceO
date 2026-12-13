"""Model files: pinned URLs + SHA-256, downloaded once into a local cache.

Licensing (checked 2026-12-13):
- YuNet face detector (opencv_zoo, models/face_detection_yunet): MIT.
- AuraFace-v1 recogniser (fal/AuraFace-v1, glintr100.onnx): Apache-2.0.
  Its SHA-256 differs from InsightFace antelopev2's glintr100.onnx
  (4ab1d643...), i.e. it is a different set of weights. The other .onnx files
  in that repo (scrfd, 1k3d68, 2d106det, genderage) are byte-identical to
  InsightFace's non-commercial antelopev2 pack: never download or use them.
"""

from __future__ import annotations

import hashlib
import os
import urllib.request
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class ModelFile:
    name: str
    url: str
    sha256: str
    size: int


YUNET = ModelFile(
    name="face_detection_yunet_2023mar.onnx",
    url="https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
    sha256="8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    size=232_589,
)

AURAFACE = ModelFile(
    name="auraface_v1_glintr100.onnx",
    url="https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx",
    sha256="a7933ea5330113b01c9b60351d8f4c33003f145d8470ac5f0e52ee2effe25c60",
    size=260_694_151,
)

ALL_MODELS = (YUNET, AURAFACE)


def cache_dir() -> Path:
    """FACEO_MODEL_DIR overrides the default (worker/.cache/models)."""
    env = os.environ.get("FACEO_MODEL_DIR")
    return Path(env) if env else Path(__file__).resolve().parent.parent / ".cache" / "models"


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure_model(model: ModelFile) -> Path:
    """Return the local path of `model`, downloading and verifying it if needed."""
    target = cache_dir() / model.name
    if target.exists() and target.stat().st_size == model.size:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".part")
    print(f"[models] downloading {model.name} ({model.size / 1e6:.1f} MB)…", flush=True)
    urllib.request.urlretrieve(model.url, tmp)
    digest = _sha256(tmp)
    if digest != model.sha256:
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"{model.name}: SHA-256 mismatch (got {digest})")
    tmp.replace(target)
    return target


def ensure_all() -> dict[str, Path]:
    return {m.name: ensure_model(m) for m in ALL_MODELS}


if __name__ == "__main__":
    for name, path in ensure_all().items():
        print(name, "->", path)
