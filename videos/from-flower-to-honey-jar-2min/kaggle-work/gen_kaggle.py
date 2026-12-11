"""Generate Kaggle kernel scripts (probe + full) from template_render.py.

Embeds index.html (gzip+base64) so kernels are self-contained — no dataset needed.
Usage: python3 gen_kaggle.py   (run from the project root or anywhere)
"""
import base64
import gzip
import json
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
html = (ROOT / "index.html").read_bytes()
b64 = base64.b64encode(gzip.compress(html, 9)).decode()
# chunk so the generated .py stays readable / safe for editors
b64 = "\n".join(b64[i:i + 1000] for i in range(0, len(b64), 1000))
template = (HERE / "template_render.py").read_text()

meta_base = {
    "language": "python",
    "kernel_type": "script",
    "is_private": True,
    "enable_gpu": True,
    "enable_tpu": False,
    "enable_internet": True,
    "keywords": [],
    "dataset_sources": [],
    "kernel_sources": [],
    "competition_sources": [],
    "model_sources": [],
}

for mode, slug, title in [
    ("probe", "paper-popup-honey-probe", "Paper Pop-Up Honey Kaggle Probe"),
    ("full", "paper-popup-honey-render", "Paper Pop-Up Honey Kaggle Render"),
]:
    outdir = HERE / ("probe" if mode == "probe" else "full")
    outdir.mkdir(parents=True, exist_ok=True)
    code = template.replace("@@MODE@@", mode).replace(
        '"@@HTML_B64@@"', '"""\n' + b64 + '\n"""')
    fname = "probe.py" if mode == "probe" else "render.py"
    (outdir / fname).write_text(code)
    meta = dict(meta_base, id=f"itsmeakash248/{slug}", title=title, code_file=fname)
    (outdir / "kernel-metadata.json").write_text(json.dumps(meta, indent=2))
    print(outdir / fname, len(code), "->", outdir / "kernel-metadata.json")
