# Kaggle work log — from-flower-to-honey-jar-2min

Date: 2026-12-11 (all times UTC). Subject: paper pop-up book Three.js film
"From flower to honey jar", 120 s / 3600 frames @ 30 fps / 1920×1080.
The renderable page itself is in `../bundle.tar.gz` (`index.html`, 120 s player).
The delivered MP4 was rendered locally (see Conclusion).

## Question

Can Kaggle render the WebGL page — T4 GPU (`NvidiaTeslaT4`) or TPU v5e-8 —
faster than the local machine, per the "render on cloud" preference and the
local-only-as-fallback rule?

## TL;DR answer

**No.** On Kaggle, headless Chrome renders via SwiftShader (CPU emulation),
not the T4: **~53 s/frame** at samples 16 (probe3, below), vs ~0.4–0.7 s/frame
locally on an AMD GPU via Vulkan. 3600 frames ≈ 53 h, but a Kaggle kernel
times out at 6 h (sent with `-t 21600`) after only ~400 frames — no MP4.
TPU has no graphics path at all. All Kaggle kernels for this project have
been deleted; nothing is running or queued.

## Kaggle machine (from probe 1 environment dump)

2× Tesla T4 15 GB, 4 CPU cores, 31 GiB RAM, ffmpeg + loudnorm present,
internet OK, runs as root, Python 3.13.16, driver 580.178.04. CLI 2.2.5 in a
local venv (`/tmp/opencode/kaggle-venv`), auth via `~/.kaggle/access_token`
(never commit the token).

## Kernel history

Slugs are title-derived. All kernels private, GPU + internet on.

| Kernel | Purpose | Outcome |
|---|---|---|
| `paper-pop-up-honey-kaggle-probe` | env + browser launch test | COMPLETE but `trials: []` — pip install succeeded, then my probe crashed on `playwright.__version__` (no such attribute) before installing the browser |
| `paper-pop-up-honey-kaggle-probe-2` | retry after version-check fix | COMPLETE; every launch trial failed: `libatk-1.0.so.0: cannot open shared object file` — headless-shell system deps missing, and the `--with-deps` retry only triggered on *install* failure, not launch failure |
| `paper-pop-up-honey-kaggle-probe-3` | retry, always `playwright install --with-deps chromium` | **COMPLETE, `ok: true`** — started 17:01:01Z, boot 54.6 s, renderer `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)…))`, WebGL 2.0, `frame_s: {1.2: 54.34, 4.1: 54.92, 8.4: 49.77}` @ samples 16. Captured PNGs verified visually correct (see artifact below) |
| `paper-pop-up-honey-kaggle-render` (v1) | full 3600-frame render | Pushed with the broken deps logic; **deleted while QUEUED** after probe 2 diagnosis |
| `paper-pop-up-honey-kaggle-render` (v2) | full render, fixed template | Started 16:11:55Z, still RUNNING at last checks; **deleted 2026-12-11 on operator instruction**, ~5 h before its 6 h cap would have killed it at ~400 frames |
| `paper-pop-up-honey-kaggle-tpu-probe` | TPU v5e-8 test | QUEUED from ~14:47Z, never got a worker; **deleted 2026-12-11**. Moot anyway: TPU has no WebGL/graphics path |

Queue waits were long throughout (probe 1 waited ~42 min; probe 3 similar).

## Why Kaggle is slow for this (the load-bearing finding)

The T4s are exposed for CUDA compute. Playwright's `chrome-headless-shell`
uses ANGLE → Vulkan **SwiftShader**, i.e. software rasterisation on 4 CPU
cores; the GPU is never used for WebGL. Local rendering used Playwright
Chromium on a real AMD GPU (Vulkan): ~122–221 s per 300-frame chunk
(≈0.4–0.7 s/frame, samples 16, JPEG capture).

Untested alternative: full Chromium (not headless-shell) under Xvfb with
GPU/ANGLE flags against `/dev/nvidia*`. Not pursued — ~1 h queue waits per
trial make iteration slow, and the local render was already delivered.

Quota note: Kaggle GPU and TPU pools are separate (roughly T4 ≈30 h/week,
12 h max session; TPU ≈20 h/week, 9 h max — recheck in the account UI).
The render kernel burned ~1.3 h of T4 quota before deletion.

## Local CLI gotcha: IPv6 hang (important)

`kaggle kernels status` etc. intermittently hung with zero output (120 s
timeouts, earlier `RemoteDisconnected` tracebacks during OAuth introspection).
Cause: DNS returns an IPv6 NAT64 address (`64:ff9b::…`) first for
`api.kaggle.com`; Python prefers it and hangs. `curl -4` works in ~1 s.

Fix used for all late checks — `kaggle4.py` (archived in this dir) forces
`AF_INET` in `socket.getaddrinfo`, then runs the normal CLI entry point:

```
/tmp/opencode/kaggle-venv/bin/python kaggle4.py kernels status itsmeakash248/<slug>
```

With the wrapper, status/push/output/delete all answer instantly.

## How the kernels were built

Self-contained — no dataset needed. `gen_kaggle.py` embeds `index.html`
(gzip + base64) into `template_render.py` to produce probe/full scripts that
pip-install Playwright, serve the page locally, seek frames via
`window.seek(t)`, capture JPEGs, and pipe to ffmpeg (+ offline loudnorm audio).
Push shape:

```
kaggle kernels push -p kaggle/full --accelerator NvidiaTeslaT4 -t 21600
```

Kernel sources as pushed are archived in this dir (`render.py` is the exact
full-render kernel code; embedded page byte-verified against the delivered
`index.html`, including the turning-leaves fix). Working copies live in the
project at `/home/akash/work/paper-pop-up-honey/kaggle/`
(`template_render.py`, `gen_kaggle.py`, `full/`, `probe*/`).

## Artifacts in this directory

- `probe3-summary.json` — verbatim probe3 `kaggle-summary.json` (renderer, boot/frame timings)
- `probe3-frame-t8.4.jpg` — downscaled JPEG of the probe3 capture at t=8.4 s (original PNG 3.4 MB, from kernel output; spread 1 renders correctly on Kaggle)
- `kaggle4.py` — IPv4-forcing Kaggle CLI wrapper (see gotcha above)
- `render.py`, `template_render.py`, `gen_kaggle.py` — kernel sources as pushed

## Conclusion / final status

- The delivered 2-minute MP4 was rendered **locally** (samples 16, 3600
  frames, exactly 120.000 s, −15.1 LUFS) under the fallback rule — first
  finish wins, and local finished ~50 h before Kaggle could have.
- GitHub render-cloud bundle is staged in `../` (commit `d8d92bb`,
  3600 frames @ 30 fps) but `render.yml` was **not dispatched**: the GH
  farm has the same SwiftShader problem (historically 170–240 s boot+frame
  per chunk on its runners).
- Kaggle: no running/queued kernels for this project. Probes 1–3 remain as
  completed idle records; render and TPU kernels are deleted.
