# FaceO face worker

Finds and describes faces on the server. The app only uploads photos; this
worker detects every face, computes a 512-number signature for it and stores
the tags in Supabase through `service_role`-only RPCs.

| Step | Model | License |
|---|---|---|
| Detection (5 landmarks) | YuNet `face_detection_yunet_2023mar.onnx` (OpenCV) | MIT |
| Signature (512-d, cosine) | AuraFace-v1 `glintr100.onnx` (fal) | Apache-2.0 |

Only these two files are used (pinned by SHA-256 in `faceo_worker/models.py`).
The rest of the AuraFace repo is the non-commercial InsightFace pack: don't add it.
CPU only, about 0.7 s per photo with 4 cores.

## How it runs

```
app ── upload ──▶ photos row (face_status = pending)
                    │ trigger (pg_net) ── POST /process ──▶ worker run_queue
                    │ pg_cron every 5 min: only if photos have waited > 1 min
worker ── worker_claim_photos (lease) → R2 GET → detect (4 rotations)
       ── thumbnail to R2 if missing → worker_ingest_photo_v2 (matching in SQL)
       ── dHash + sharpness → worker_set_photo_quality (near-duplicates, "best first")
app ── POST /enroll (selfies, user JWT)      → worker_set_face_reference
app ── POST /manual-face (box, user JWT)     → worker_add_manual_face
```

Near-duplicates: photos of one group whose 64-bit dHash differs by ≤ 6 bits and
that were taken within 5 minutes form a set; the sharpest is the leader and the
others get `dup_of` (migration `20261220000000_photo_duplicates.sql`). A failure
there only logs a warning, so the worker can be deployed before the migration.

A photo is tried at most 3 times (`face_worker_max_attempts()`), then it is
`failed` until a member taps "Try again" (`request_face_scan`).

## Local

```bash
cd worker
python -m venv .venv && .venv/Scripts/pip install -r requirements.txt -r requirements-dev.txt
.venv/Scripts/python -m pytest                          # unit + API tests
FACEO_TEST_IMAGES=<folder> .venv/Scripts/python -m pytest  # + real-photo tests
.venv/Scripts/python bench.py <folder>                  # HTML report in .cache/bench
```

`worker/.env` (never commit it):

```
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_SERVICE_KEY=<service_role / secret key>
SUPABASE_ANON_KEY=<anon / publishable key>      # to check users' tokens
R2_ACCOUNT_ID=...  R2_ACCESS_KEY_ID=...  R2_SECRET_ACCESS_KEY=...  R2_BUCKET=...
R2_PUBLIC_URL=https://<public bucket domain>
WORKER_WEBHOOK_SECRET=<long random string>       # same value as in Vault
ALLOWED_ORIGINS=https://faceo.example.com,http://localhost:5173
FACEO_DRY_RUN=1                                  # read-only: nothing is written
```

`python -m faceo_worker.cli analyze <storage_key ...>` runs the pipeline on
photos from R2 without writing anything (with `FACEO_DRY_RUN=1` only
`R2_PUBLIC_URL` is needed).

`python -m faceo_worker.local_server` serves the same API on
http://localhost:8000 and drains the queue every 5 seconds (a hosted database
can't wake a worker on localhost). Point the app at it with
`VITE_FACE_WORKER_URL=http://localhost:8000` in `client/.env.local`, and add
`http://localhost:5173` to `ALLOWED_ORIGINS`.

## Deploy (Modal)

```bash
modal secret create faceo-worker SUPABASE_URL=... SUPABASE_SERVICE_KEY=... SUPABASE_ANON_KEY=... \
  R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=... R2_PUBLIC_URL=... \
  WORKER_WEBHOOK_SECRET=... ALLOWED_ORIGINS=...
modal deploy modal_app.py
```

The web endpoint is `https://<workspace>--faceo-face-worker-web.modal.run`.
Put it in the client's `VITE_FACE_WORKER_URL` and in Supabase Vault:

```sql
select vault.create_secret('https://<workspace>--faceo-face-worker-web.modal.run', 'faceo_worker_url');
select vault.create_secret('<WORKER_WEBHOOK_SECRET>', 'faceo_worker_secret');
```

## Switching an existing database over (once)

Photos and profiles made by the old in-browser model (128-d) must be
re-embedded before the app switches. In this order:

1. Full database backup.
2. Apply `20261214000000_face_worker_v2.sql` and `20261215000000_face_reembed.sql`
   (additive: the old app keeps working).
3. `python -m faceo_worker.cli reembed --preview 10` (read-only) and review.
4. `python -m faceo_worker.cli reembed` (or `modal run modal_app.py::reembed_all`),
   then `reembed-users`, then `reembed-finish`.
5. Deploy the worker, create the Vault secrets.
6. Apply `20261216000000_face_worker_cutover.sql`, then release the new app.

Members whose old profile could not be converted (fewer than 2 trusted faces)
are asked for a new selfie.
