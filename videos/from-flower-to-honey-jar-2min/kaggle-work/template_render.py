# Paper Pop-Up Honey — Kaggle render harness (generated; do not edit directly).
# MODE is set by gen_kaggle.py: "probe" renders 3 timed frames, "full" renders the whole 9 s MP4.
# The player page (index.html) is embedded as base64(gzip(...)) so the kernel is self-contained:
# no Kaggle dataset needed. Page needs internet for three.js (jsDelivr import-map) + Fraunces font.
import base64
import functools
import gzip
import http.server
import json
import pathlib
import subprocess
import sys
import threading
import time
import traceback

MODE = "@@MODE@@"
FPS = 30
SAMPLES = "16"
HTML_B64 = "@@HTML_B64@@"
WORK = pathlib.Path("/kaggle/working")
PROJ = WORK / "project"
PROJ.mkdir(parents=True, exist_ok=True)
(PROJ / "index.html").write_bytes(gzip.decompress(base64.b64decode(HTML_B64)))

summary = {"mode": MODE, "trials": [], "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}


def log(*a):
    print(*a, flush=True)


def sh(cmd, timeout=120):
    """Run shell command, log tail, return (rc, output)."""
    log(f"$ {cmd}")
    try:
        r = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
        out = (r.stdout or "") + (r.stderr or "")
        log(out[-4000:])
        return r.returncode, out
    except Exception as e:
        log(f"!! {cmd} failed: {e}")
        return -1, str(e)


def env_probe():
    rc, out = sh("nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv 2>&1; nproc; free -h | head -2; uname -a; python3 -V", 60)
    summary["nvidia_smi"] = out[-2000:]
    rc, out = sh("which ffmpeg chromium chromium-browser google-chrome google-chrome-stable node xvfb-run; ffmpeg -hide_banner -filters 2>/dev/null | grep -w loudnorm; echo filters_rc=$?", 60)
    summary["binaries"] = out[-2000:]
    rc, out = sh("curl -sI -m 20 https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js | head -3; curl -sI -m 20 'https://fonts.googleapis.com/css2?family=Fraunces:wght@700&display=swap' | head -3", 60)
    summary["internet"] = out[-1000:]


def install_playwright():
    rc, out = sh(f"{sys.executable} -m pip install -q playwright", 600)
    summary["playwright_pip_rc"] = rc
    if rc != 0:
        return False
    rc, out = sh(f"{sys.executable} -c \"import playwright; print('playwright import ok')\"", 120)
    if rc != 0:
        summary["playwright_import_rc"] = rc
        return False
    # Always install with deps: on Kaggle the browser downloads fine but fails to *launch*
    # without system libs (libatk etc. missing in the base image; kernels run as root so apt works).
    rc, out = sh(f"{sys.executable} -m playwright install --with-deps chromium 2>&1 | tail -8", 1500)
    log("playwright install --with-deps chromium rc:", rc)
    summary["playwright_install_rc"] = rc
    if rc != 0:
        rc2, out2 = sh(f"{sys.executable} -m playwright install chromium 2>&1 | tail -5", 900)
        log("playwright install chromium (fallback) rc:", rc2)
        summary["playwright_install_fallback_rc"] = rc2
        if rc2 != 0:
            return False
    return True


def serve():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(PROJ))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 8765), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


LAUNCH_TRIALS = [
    ("pw-default", []),
    ("pw-swiftshader", ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"]),
    ("pw-angle-egl-gpu", ["--use-gl=angle", "--use-angle=gl-egl", "--ignore-gpu-blocklist"]),
    ("pw-swiftshader-webgl", ["--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"]),
]


def try_trial(pw, name, args, httpd_port):
    t = {"name": name, "args": args, "ok": False}
    t0 = time.time()
    browser = None
    try:
        browser = pw.chromium.launch(args=args, timeout=120_000)
        page = browser.new_page(viewport={"width": 1980, "height": 1220})
        page.on("pageerror", lambda e: log("PAGEERROR:", str(e)[:400]))
        page.goto(f"http://127.0.0.1:{httpd_port}/index.html?samples={SAMPLES}", timeout=120_000, wait_until="domcontentloaded")
        page.wait_for_function("window.__playerReady === true", timeout=180_000)
        t["boot_s"] = round(time.time() - t0, 1)
        t["renderer"] = page.evaluate("""() => { const gl = window.S.renderer.getContext();
            const d = gl.getExtension('WEBGL_debug_renderer_info');
            return { vendor: d ? gl.getParameter(d.UNMASKED_VENDOR_WEBGL) : '?',
                     renderer: d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : '?',
                     version: gl.getParameter(gl.VERSION), dur: window.DURATION, samples: window.S.samples }; }""")
        log("trial", name, "renderer:", t["renderer"])
        frames = [1.2, 4.1, 8.4] if MODE == "probe" else None
        t["frame_s"] = {}
        if MODE == "probe":
            for tt in frames:
                a = time.time()
                url = page.evaluate(f"window.seek({tt}); window.S.renderer.getContext().finish(); document.getElementById('stage').toDataURL('image/png')")
                fpath = WORK / f"probe-{name}-t{tt}.png"
                fpath.write_bytes(base64.b64decode(url.split(",", 1)[1]))
                dt = round(time.time() - a, 2)
                t["frame_s"][str(tt)] = dt
                log(f"  frame t={tt}: {dt}s -> {fpath.name} ({fpath.stat().st_size} bytes)")
        else:
            # Full render: audio offline first, then 270 frames piped to ffmpeg.
            import array, wave
            a = time.time()
            audio = page.evaluate("""async () => {
              const r = await SOUND.renderOffline((k) => window.HONEY_STYLE.sound(k), window.DURATION, 48000, { voiceover: false });
              const bytes = new Uint8Array(r.inter.buffer, r.inter.byteOffset, r.inter.byteLength);
              let bin = ''; const CH = 0x8000;
              for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
              return { b64: btoa(bin), peak: r.peak, frames: r.frames, sr: r.sr }; }""")
            t["audio_s"] = round(time.time() - a, 1)
            t["audio_peak"] = audio["peak"]
            floats = array.array("f"); floats.frombytes(base64.b64decode(audio["b64"]))
            pcm = array.array("h", (int(max(-1.0, min(1.0, v)) * 32767) for v in floats))
            wav_path = WORK / "audio.wav"
            with wave.open(str(wav_path), "wb") as wf:
                wf.setnchannels(2); wf.setsampwidth(2); wf.setframerate(audio["sr"]); wf.writeframes(pcm.tobytes())
            out_mp4 = WORK / "from-flower-to-honey-jar.mp4"
            proc = subprocess.Popen(["ffmpeg", "-y", "-f", "image2pipe", "-vcodec", "png", "-framerate", str(FPS), "-i", "pipe:0",
                "-i", str(wav_path), "-filter:a", "loudnorm=I=-15:TP=-1.5:LRA=11", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-crf", "17", "-preset", "medium", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart",
                "-shortest", str(out_mp4)], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            n = int(round(page.evaluate("window.DURATION") * FPS))
            a = time.time()
            for i in range(n):
                url = page.evaluate(f"window.seek({i / FPS}); window.S.renderer.getContext().finish(); document.getElementById('stage').toDataURL('image/png')")
                proc.stdin.write(base64.b64decode(url.split(",", 1)[1]))
                if (i + 1) % 30 == 0:
                    log(f"frame {i+1}/{n} elapsed {time.time()-a:.1f}s")
            proc.stdin.close()
            err = proc.stderr.read().decode(errors="ignore")
            rc = proc.wait()
            t["ffmpeg_rc"] = rc
            t["frames_s"] = round(time.time() - a, 1)
            if rc != 0:
                log(err[-3000:]); raise RuntimeError(f"ffmpeg failed rc={rc}")
            t["mp4_bytes"] = out_mp4.stat().st_size
            sh(f"ffprobe -v error -show_entries format=duration,size -show_entries stream=codec_type,codec_name,width,height,nb_frames -of default=noprint_wrappers=1 {out_mp4}", 60)
        t["ok"] = True
    except Exception as e:
        t["error"] = f"{type(e).__name__}: {e}"
        log("trial", name, "FAILED:", t["error"])
        log(traceback.format_exc()[-2500:])
    finally:
        if browser:
            try: browser.close()
            except Exception: pass
        summary["trials"].append(t)
    return t["ok"]


def main():
    t_start = time.time()
    env_probe()
    httpd = serve()
    port = httpd.server_address[1]
    if install_playwright():
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            for name, args in LAUNCH_TRIALS:
                # A too-slow trial still proves little; stop at first success.
                if try_trial(pw, name, args, port):
                    break
    summary["total_s"] = round(time.time() - t_start, 1)
    (WORK / "kaggle-summary.json").write_text(json.dumps(summary, indent=2))
    log("KAGGLE_SUMMARY_JSON_START")
    log(json.dumps(summary, indent=2))
    log("KAGGLE_SUMMARY_JSON_END")


main()
