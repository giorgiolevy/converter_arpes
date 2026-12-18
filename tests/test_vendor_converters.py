#!/usr/bin/env python3
"""Test the Scienta Igor and SPECS Prodigy converters on public sample files.

Fetches the files listed in tests/vendor_fixtures.json (pinned commits, sha256-checked)
into tests/.fixtures/ (not committed), converts them into tests/.out/, and checks each
result against a reference that shares no code with the converters:
  - Scienta (.ibw, .pxt): ERLabPy's own reading of the same files (its *_expected_* files):
    the same values and axes, up to the energy sign convention and float32 storage;
  - SPECS .sp2: the sum of all channels over the total integration time against the count
    rate the header reports (within 5 %), the grid size and the axis ranges;
  - SPECS .xy: every number of the file read by a plain regular expression: the values'
    sum and count equal the converted array's.
Then run:  node tests/viewer_check.js <dataviewer index.html> tests/.out
Usage: python3 tests/test_vendor_converters.py   (from the repository root)
"""
import hashlib
import json
import os
import re
import sys
import urllib.request

import h5py
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "python"))
import scienta_igor  # noqa: E402
import specs_prodigy  # noqa: E402

FIX = os.path.join(ROOT, "tests", ".fixtures")
OUT = os.path.join(ROOT, "tests", ".out")
fails = 0


def check(name, ok, detail=""):
    global fails
    fails += 0 if ok else 1
    print(("ok   " if ok else "FAIL ") + name + ("  (" + detail + ")" if detail else ""))


def fetch():
    os.makedirs(FIX, exist_ok=True)
    cfg = json.load(open(os.path.join(ROOT, "tests", "vendor_fixtures.json")))
    for f in cfg["files"]:
        p = os.path.join(FIX, f["name"])
        if not (os.path.exists(p) and hashlib.sha256(open(p, "rb").read()).hexdigest() == f["sha256"]):
            urllib.request.urlretrieve(f["url"], p)
        got = hashlib.sha256(open(p, "rb").read()).hexdigest()
        if got != f["sha256"]:
            raise SystemExit("sha256 mismatch for " + f["name"])


def read_out(path):
    """(data, [axis arrays in data order], [axis names]) from a converted file."""
    with h5py.File(path, "r") as h:
        if "Data2d" in h:
            return h["Data2d"][()], [h["YAXIS"][()], h["XAXIS"][()]], [h["YAXIS"].attrs["yname"].decode(), h["XAXIS"].attrs["xname"].decode()]
        return h["DATA"][()].astype(np.float64), [h[k + "AXIS"][()] for k in "ZYX"], [h[k + "NAME"][()].decode() for k in "ZYX"]


def match_axis(mine, ref, signs=(1, -1)):
    """Index order into ref that reproduces mine (float32), allowing a sign flip; None if none."""
    for s in signs:
        c = s * np.asarray(ref, dtype=np.float64)
        order = np.argsort(c, kind="stable")
        if len(c) == len(mine) and np.allclose(mine, c[order].astype(np.float32), rtol=0, atol=1e-5 * max(1, np.max(np.abs(c)))):
            return order, s
    return None, None


def scienta_case(src, expected, var, index=None):
    out = os.path.join(OUT, os.path.splitext(src)[0] + ".h5")
    scienta_igor.convert(os.path.join(FIX, src), out)
    D, axes, names = read_out(out)
    with h5py.File(os.path.join(FIX, expected), "r") as h:
        R = h[var][()].astype(np.float64)
        dims = [d.decode() if isinstance(d, bytes) else d for d in h[var].attrs.get("_Netcdf4Dimensions", [])] or None
        coords = {k: h[k][()] for k in ("eV", "alpha", "beta") if k in h and h[k].ndim == 1}
    if index is not None:              # reference stacks several sweeps; this file is one of them
        R = R[index]
    # reference dimension order by axis lengths: eV, alpha, (beta)
    ref_dims = []
    for n in R.shape:
        for k, c in coords.items():
            if len(c) == n and k not in ref_dims:
                ref_dims.append(k)
                break
    want = ["eV", "alpha"] if D.ndim == 2 else ["eV", "beta", "alpha"]   # my output order: energy, (scan), detector angle
    R = np.transpose(R, [ref_dims.index(k) for k in want])
    sign = None
    for d, k in enumerate(want):
        order, s = match_axis(axes[d], coords[k], signs=(1, -1) if k == "eV" else (1,))
        check(f"{src}: axis {names[d]} matches ERLabPy '{k}'" + (" (opposite sign)" if s == -1 else ""), order is not None)
        if order is None:
            return
        R = np.take(R, order, axis=d)
    tol = 0 if D.dtype == np.float64 and out.endswith(".h5") and D.ndim == 2 else 1e-6
    rel = np.max(np.abs(D - R)) / max(np.max(np.abs(R)), 1e-30)
    check(f"{src}: values equal ERLabPy's, shape {D.shape}", rel <= max(tol, 1e-7 if D.ndim == 2 else 1e-6), f"max relative difference {rel:.1e}")


def main():
    fetch()
    os.makedirs(OUT, exist_ok=True)
    # --- Scienta: against ERLabPy
    scienta_case("f0001f_001.ibw", "da30_expected_f0001f_001.h5", "f_019")
    scienta_case("f0003.pxt", "da30_expected_f0003.h5", "Ep0P5_swept")
    scienta_case("Sample0025.pxt", "esm_expected_Sample0025.h5", "025")
    scienta_case("f_005_S001.pxt", "merlin_expected_5.h5", "Dither10", index=0)
    scienta_case("lp.ibw", "merlin_expected_lp.h5", "wave0")
    # --- SPECS .sp2: count rate, grid, ranges
    src = os.path.join(FIX, "GrIr_111_20230410_1.sp2")
    out = os.path.join(OUT, "GrIr_111_20230410_1.h5")
    (_, s), = specs_prodigy.convert(src, out)
    D, axes, names = read_out(out)
    m = s["certification_metadata"]
    rate = D.sum() / m["total_integration_time_s"]
    check("sp2: sum / total integration time vs header count rate", abs(rate / m["count_rate_cps"] - 1) < 0.05,
          f"{rate:.0f} vs {m['count_rate_cps']:.0f} cps")
    check("sp2: grid 200 angles x 1500 energies", D.shape == (1500, 200) or D.shape == (200, 1500), str(D.shape))
    check("sp2: energy axis inside X Range 4.9-5.7 eV", 4.9 < axes[0].min() < axes[0].max() < 5.7, f"{axes[0].min():.4f}-{axes[0].max():.4f}")
    check("sp2: angle axis inside Y Range -12-11.5 deg", -12 < axes[1].min() < axes[1].max() < 11.5, f"{axes[1].min():.3f}-{axes[1].max():.3f}")
    # --- SPECS .xy: every number read independently
    for f in ("BLGr_K_cut.xy", "Phelix_cut.xy", "BLGr_GK_map.xy"):
        src = os.path.join(FIX, f)
        out = os.path.join(OUT, os.path.splitext(f)[0] + ".h5")
        specs_prodigy.convert(src, out)
        D, axes, names = read_out(out)
        vals = []
        for line in open(src, encoding="latin-1"):
            if re.match(r"^\s*-?\d", line):
                vals.append(float(line.split()[1]))
        vals = np.array(vals)
        rel = abs(D.sum() - vals.sum()) / vals.sum()
        check(f"{f}: {vals.size} values, sum equals the file's", D.size == vals.size and rel < (1e-12 if D.ndim == 2 else 1e-6),
              f"{D.size} vs {vals.size}, relative sum difference {rel:.1e}, shape {D.shape}")
    print("vendor converters: %d failure(s)" % fails)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
