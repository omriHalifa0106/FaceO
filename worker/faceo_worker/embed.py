"""Face alignment (5-point similarity transform) + AuraFace 512-d embeddings."""

from __future__ import annotations

import os
from pathlib import Path

import cv2
import numpy as np
import onnx
import onnxruntime as ort

# The AuraFace graph declares its output as [1, 512] but takes any batch size;
# onnxruntime warns on every batched run. Errors still get through.
ort.set_default_logger_severity(3)

EMBEDDING_DIMENSIONS = 512
ALIGNED_SIZE = 112

# Standard ArcFace 112x112 landmark template (image-left eye first).
ARCFACE_TEMPLATE = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)


def _umeyama(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """Least-squares similarity transform (rotation + uniform scale + shift), 2x3."""
    src_mean, dst_mean = src.mean(axis=0), dst.mean(axis=0)
    src_c, dst_c = src - src_mean, dst - dst_mean
    cov = dst_c.T @ src_c / len(src)
    u, s, vt = np.linalg.svd(cov)
    d = np.ones(2)
    if np.linalg.det(u) * np.linalg.det(vt) < 0:
        d[-1] = -1
    rot = u @ np.diag(d) @ vt
    scale = (s * d).sum() / src_c.var(axis=0).sum()
    m = np.zeros((2, 3), np.float32)
    m[:, :2] = scale * rot
    m[:, 2] = dst_mean - scale * rot @ src_mean
    return m


def align_face(bgr: np.ndarray, landmarks: np.ndarray) -> np.ndarray:
    """Warp the face so its 5 landmarks sit on the ArcFace template; returns 112x112 BGR."""
    m = _umeyama(landmarks.astype(np.float64), ARCFACE_TEMPLATE.astype(np.float64))
    return cv2.warpAffine(bgr, m, (ALIGNED_SIZE, ALIGNED_SIZE), borderValue=0.0)


def _input_normalisation(model_path: Path) -> tuple[float, float]:
    """Same heuristic as InsightFace's ArcFaceONNX: graphs that start with Sub/Mul normalise themselves."""
    graph = onnx.load(str(model_path), load_external_data=False).graph
    ops = {node.op_type for node in graph.node[:8]}
    return (0.0, 1.0) if ops & {"Sub", "Mul"} else (127.5, 127.5)


def _threads() -> int:
    env = os.environ.get("FACEO_THREADS")
    return int(env) if env else max(1, os.cpu_count() or 1)


class Embedder:
    def __init__(self, model_path: Path | str):
        model_path = Path(model_path)
        self.mean, self.std = _input_normalisation(model_path)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = _threads()
        self._session = ort.InferenceSession(str(model_path), sess_options=opts, providers=["CPUExecutionProvider"])
        inp = self._session.get_inputs()[0]
        self._input = inp.name
        # A fixed batch dimension (int 1) means one face per run.
        self._max_batch = inp.shape[0] if isinstance(inp.shape[0], int) else 32

    def embed_aligned(self, crops: list[np.ndarray]) -> np.ndarray:
        """112x112 BGR crops -> (N, 512) L2-normalised float32."""
        if not crops:
            return np.zeros((0, EMBEDDING_DIMENSIONS), np.float32)
        out = []
        for i in range(0, len(crops), self._max_batch):
            blob = cv2.dnn.blobFromImages(
                crops[i : i + self._max_batch],
                1.0 / self.std,
                (ALIGNED_SIZE, ALIGNED_SIZE),
                (self.mean, self.mean, self.mean),
                swapRB=True,
            )
            out.append(self._session.run(None, {self._input: blob})[0])
        emb = np.concatenate(out).astype(np.float32)
        emb /= np.linalg.norm(emb, axis=1, keepdims=True) + 1e-12
        return emb


def cosine_distance(a: np.ndarray, b: np.ndarray) -> float:
    """pgvector `<=>` on L2-normalised vectors: 1 - cos."""
    return float(1.0 - np.dot(a, b))
