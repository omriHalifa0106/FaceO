"""Stage-0 feasibility bench: run the worker pipeline on a local folder of photos.

    python bench.py "C:/path/to/photos" [--out .cache/bench] [--threshold 0.6] [--rotation-test]

Writes (all local, gitignored; contains face crops of real people):
  report.html   photos with boxes, identity clusters, closest cross-photo pairs, timings
  results.json  per-photo faces incl. embeddings (for threshold calibration)
"""

from __future__ import annotations

import argparse
import html
import io
import json
import statistics
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from faceo_worker.embed import align_face, cosine_distance
from faceo_worker.pipeline import MAX_ANALYSIS_SIDE, Pipeline, load_image

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
THRESHOLDS = (0.5, 0.55, 0.6, 0.65, 0.7)


def work_bgr(data: bytes) -> np.ndarray:
    img = load_image(data)
    img.thumbnail((MAX_ANALYSIS_SIDE, MAX_ANALYSIS_SIDE), Image.Resampling.LANCZOS)
    return np.ascontiguousarray(np.asarray(img)[:, :, ::-1])


def cluster(faces: list[dict], threshold: float) -> list[int]:
    """Mimic the DB matcher: each face joins the nearest earlier face's identity if
    closer than `threshold` and that identity isn't already in the same photo."""
    labels: list[int] = []
    photos_of: dict[int, set[int]] = {}
    for i, f in enumerate(faces):
        best, best_d = None, threshold
        for j in range(i):
            if f["photo"] in photos_of[labels[j]]:
                continue
            d = cosine_distance(f["emb"], faces[j]["emb"])
            if d < best_d:
                best, best_d = labels[j], d
        label = best if best is not None else (max(labels) + 1 if labels else 0)
        labels.append(label)
        photos_of.setdefault(label, set()).add(f["photo"])
    return labels


def rotation_test(pipe: Pipeline, data: bytes, base_faces) -> list[dict]:
    """Rotate the photo (pixels, no EXIF) and check the same faces come back with the same embeddings."""
    img = load_image(data)
    out = []
    for angle in (90, 180, 270):
        buf = io.BytesIO()
        img.rotate(-angle, expand=True).save(buf, "JPEG", quality=92)  # PIL rotates counter-clockwise
        res = pipe.analyze(buf.getvalue(), thumbnail=False)
        dists = []
        for bf in base_faces:
            if res.faces:
                e = np.array(bf.embedding, np.float32)
                dists.append(min(cosine_distance(e, np.array(rf.embedding, np.float32)) for rf in res.faces))
        out.append(
            {
                "angle": angle,
                "faces": len(res.faces),
                "expected": len(base_faces),
                "rotation_used": res.rotation,
                "median_dist_to_upright": round(statistics.median(dists), 3) if dists else None,
                "seconds": round(res.timings["total"], 2),
            }
        )
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", type=Path)
    ap.add_argument("--out", type=Path, default=Path(__file__).parent / ".cache" / "bench")
    ap.add_argument("--threshold", type=float, default=0.6, help="cosine distance used for the cluster view")
    ap.add_argument("--rotation-test", action="store_true")
    args = ap.parse_args()

    files = sorted(p for p in args.folder.iterdir() if p.suffix.lower() in IMAGE_EXTS)
    if not files:
        print("no images found", file=sys.stderr)
        return 1
    out = args.out
    (out / "images").mkdir(parents=True, exist_ok=True)
    (out / "crops").mkdir(parents=True, exist_ok=True)

    t = time.perf_counter()
    pipe = Pipeline()
    load_seconds = time.perf_counter() - t
    print(f"models loaded in {load_seconds:.1f}s (embedding input mean/std {pipe.embedder.mean}/{pipe.embedder.std})")

    photos, faces, rotation_results = [], [], {}
    for pi, path in enumerate(files):
        data = path.read_bytes()
        res = pipe.analyze(data)
        bgr = work_bgr(data)
        preview = load_image(data)
        preview.thumbnail((1000, 1000))
        preview.save(out / "images" / f"{pi}.jpg", quality=85)
        for fi, f in enumerate(res.faces):
            crop = align_face(bgr, f.face.landmarks)
            cv2.imwrite(str(out / "crops" / f"{pi}_{fi}.jpg"), crop)
            faces.append({"photo": pi, "idx": fi, "emb": np.array(f.embedding, np.float32), "score": f.score, "box": f.box, "side_px": float(min(f.face.box[2], f.face.box[3]))})
        photos.append({"file": path.name, "width": res.width, "height": res.height, "faces": len(res.faces), "rotation": res.rotation, "timings": {k: round(v, 3) for k, v in res.timings.items()}})
        print(f"[{pi + 1}/{len(files)}] {path.name}: {len(res.faces)} faces, rot {res.rotation}, {res.timings['total']:.2f}s")
        if args.rotation_test and res.faces:
            rotation_results[pi] = rotation_test(pipe, data, res.faces)
            for r in rotation_results[pi]:
                print(f"    rotated {r['angle']:>3}: {r['faces']}/{r['expected']} faces, used {r['rotation_used']}, median dist {r['median_dist_to_upright']}")

    # --- stats -------------------------------------------------------------
    totals = [p["timings"]["total"] for p in photos]
    steady = totals[1:] or totals  # first photo includes runtime warm-up
    labels = cluster(faces, args.threshold)
    for f, lab in zip(faces, labels):
        f["cluster"] = lab
    cluster_counts = {th: len(set(cluster(faces, th))) for th in THRESHOLDS}
    pairs = []
    for i in range(len(faces)):
        for j in range(i + 1, len(faces)):
            if faces[i]["photo"] != faces[j]["photo"]:
                pairs.append((cosine_distance(faces[i]["emb"], faces[j]["emb"]), i, j))
    pairs.sort()
    same_photo = sorted(
        cosine_distance(faces[i]["emb"], faces[j]["emb"])
        for i in range(len(faces)) for j in range(i + 1, len(faces)) if faces[i]["photo"] == faces[j]["photo"]
    )

    summary = {
        "photos": len(photos),
        "faces": len(faces),
        "model_load_s": round(load_seconds, 2),
        "first_photo_s": round(totals[0], 2),
        "median_s": round(statistics.median(steady), 3),
        "mean_s": round(statistics.mean(steady), 3),
        "max_s": round(max(steady), 3),
        "threads": pipe.embedder._session.get_session_options().intra_op_num_threads,
        "identities_by_threshold": cluster_counts,
        # Faces in the same photo are different people: their closest distance is a lower bound for the threshold.
        "min_distance_same_photo": round(same_photo[0], 3) if same_photo else None,
    }
    (out / "results.json").write_text(
        json.dumps(
            {
                "summary": summary,
                "photos": photos,
                "rotation_test": rotation_results,
                "faces": [{**{k: v for k, v in f.items() if k != "emb"}, "embedding": f["emb"].round(6).tolist()} for f in faces],
            },
            indent=1,
        ),
        encoding="utf-8",
    )
    write_report(out, summary, photos, faces, pairs, rotation_results, args.threshold)
    print(json.dumps(summary, indent=1))
    print(f"report: {(out / 'report.html').resolve()}")
    return 0


def write_report(out: Path, summary, photos, faces, pairs, rotation_results, threshold) -> None:
    hue = lambda c: (c * 137) % 360  # noqa: E731 - distinct colour per identity
    e = html.escape
    parts = [
        "<!doctype html><meta charset=utf-8><title>FaceO worker bench</title><style>",
        "body{font:14px system-ui;margin:24px;background:#f8fafc;color:#0f172a}h2{margin-top:32px}",
        ".grid{display:flex;flex-wrap:wrap;gap:16px}.card{background:#fff;border-radius:10px;padding:8px;box-shadow:0 1px 3px #0002}",
        ".ph{position:relative;display:inline-block}.ph img{display:block;max-width:460px;max-height:460px}",
        ".bx{position:absolute;border:2px solid;box-sizing:border-box}.bx span{position:absolute;top:-17px;left:-2px;font-size:11px;color:#fff;padding:0 3px}",
        ".crops img{width:72px;height:72px;border-radius:6px;margin:2px}table{border-collapse:collapse;background:#fff}td,th{padding:4px 8px;border:1px solid #e2e8f0}",
        ".pair img{width:72px;border-radius:6px}.near{background:#fef3c7}",
        "</style>",
        "<h1>FaceO worker bench</h1><pre>" + e(json.dumps(summary, indent=1)) + "</pre>",
    ]

    parts.append(f"<h2>Identities at cosine distance &lt; {threshold}</h2><div class=grid>")
    by_cluster: dict[int, list[dict]] = {}
    for f in faces:
        by_cluster.setdefault(f["cluster"], []).append(f)
    for c, members in sorted(by_cluster.items(), key=lambda kv: -len(kv[1])):
        imgs = "".join(f'<img src="crops/{m["photo"]}_{m["idx"]}.jpg" title="photo {m["photo"]} face {m["idx"]} score {m["score"]}">' for m in members)
        parts.append(f'<div class="card crops" style="border-top:4px solid hsl({hue(c)} 70% 45%)"><b>#{c}</b> ({len(members)})<br>{imgs}</div>')
    parts.append("</div>")

    parts.append("<h2>Closest cross-photo pairs (check where same-person turns into different-person)</h2><table><tr><th>distance</th><th>faces</th></tr>")
    for d, i, j in pairs[:80]:
        a, b = faces[i], faces[j]
        cls = " class=near" if abs(d - threshold) < 0.05 else ""
        parts.append(
            f'<tr{cls}><td>{d:.3f}</td><td class=pair><img src="crops/{a["photo"]}_{a["idx"]}.jpg"> <img src="crops/{b["photo"]}_{b["idx"]}.jpg"></td></tr>'
        )
    parts.append("</table>")

    if rotation_results:
        parts.append("<h2>Rotation test</h2><table><tr><th>photo</th><th>angle</th><th>faces found / upright</th><th>rotation used</th><th>median embedding distance to upright</th><th>s</th></tr>")
        for pi, rows in rotation_results.items():
            for r in rows:
                parts.append(f"<tr><td>{e(photos[pi]['file'])}</td><td>{r['angle']}</td><td>{r['faces']}/{r['expected']}</td><td>{r['rotation_used']}</td><td>{r['median_dist_to_upright']}</td><td>{r['seconds']}</td></tr>")
        parts.append("</table>")

    parts.append("<h2>Photos</h2><div class=grid>")
    for pi, p in enumerate(photos):
        boxes = "".join(
            f'<div class=bx style="left:{f["box"]["x"] * 100}%;top:{f["box"]["y"] * 100}%;width:{f["box"]["w"] * 100}%;height:{f["box"]["h"] * 100}%;border-color:hsl({hue(f["cluster"])} 70% 45%)">'
            f'<span style="background:hsl({hue(f["cluster"])} 70% 45%)">#{f["cluster"]} {f["score"]:.2f}</span></div>'
            for f in faces if f["photo"] == pi
        )
        parts.append(
            f'<div class=card><div class=ph><img src="images/{pi}.jpg">{boxes}</div>'
            f'<div>{e(p["file"])} · {p["faces"]} faces · rot {p["rotation"]} · {p["timings"]["total"]}s</div></div>'
        )
    parts.append("</div>")
    (out / "report.html").write_text("".join(parts), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
