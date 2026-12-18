#!/usr/bin/env python3
"""Convert NeXus NXmpes / NXmpes_arpes files into the simarpes HDF5 layout.

The simarpes layout (github.com/giorgiolevy/simarpes, stageTree in index.html):

  2D and 1D  ("dataviewer layout")
    /Data2d  float64 [ny, nx]   attrs: name, metadata, label
    /XAXIS   float32 [nx]       attrs: xlabel, xunit
    /YAXIS   float32 [ny]       attrs: ylabel, yunit

  3D  ("3D Data Viewer layout")
    /DATA    float32 [nz, ny, nx]
    /ZAXIS /YAXIS /XAXIS  float32
    /ZNAME /ZLABEL /ZUNIT, /YNAME ..., /XNAME ..., /NAME /LABEL /METADATA
                         fixed-length ASCII string scalars

Axis placement, following simarpes:
  2D: y = energy, x = the other axis (momentum, angle or pump-probe delay).
  3D without delay (kx, ky, E): z = energy, y = ky, x = kx.
  3D with a delay axis: z = delay (each z plane is an E-k image), y = energy,
      x = the remaining axis.
Every axis is written in ascending order; data are flipped to match. Values are
otherwise copied unchanged (no rebinning, no normalisation, no interpolation).

Added, without affecting the viewers:
  /SOURCE  (string scalar) JSON: dataset DOI, licence, original file and md5,
           every scalar metadata field of the NeXus entry (user e-mail dropped),
           and the list of transformations applied (axis flips, transposes).
  2D files carry the same JSON as the root attribute `source`.

Usage:
  python3 nxmpes_to_simarpes.py IN.nxs OUT.h5 --doi 10.5281/zenodo.NNN \
      --license cc-by-4.0 [--md5 HEX]
Needs h5py and numpy to read, and Node.js to write: files are written by
simarpes' own HDF5 writer (vendor/h5w.js, copied verbatim, see vendor/README.md),
so they have the same on-disk form as simarpes exports and open in the
dataviewer family. (Files written by libhdf5 can put an object-header
continuation where the dataviewer's structural parser loses the dataset.)
"""
import argparse
import hashlib
import json
import os
import sys

import h5py
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from simarpes_h5 import classify, is_integer_valued, order_axes, write  # noqa: E402

VERSION = "1.0.0"
DROP_KEYS = ("user/email",)


def text(v):
    if isinstance(v, bytes):
        return v.decode("utf-8", "replace")
    if isinstance(v, np.ndarray):
        if v.dtype.kind in "SOU":
            items = [text(x) for x in v.ravel()]
            return items[0] if len(items) == 1 else items
        if v.size == 1:
            return text(v.ravel()[0])
        return v.tolist()
    if isinstance(v, np.generic):
        v = v.item()
    if isinstance(v, float) and not np.isfinite(v):
        return None
    return v


def scalar_metadata(entry):
    """Every dataset of the entry with at most 32 elements, outside NXdata."""
    out = {}

    def visit(name, obj):
        if not isinstance(obj, h5py.Dataset) or name.startswith("data/"):
            return
        if name in DROP_KEYS or obj.size > 32:
            return
        val = text(obj[()])
        unit = obj.attrs.get("units")
        out[name] = {"value": val, "unit": text(unit)} if unit is not None else val

    entry.visititems(visit)
    return out


def resolve_axes(nxdata, signal):
    """Return one 1D axis dataset per signal dimension, in signal order."""
    names = [text(a) for a in np.atleast_1d(nxdata.attrs.get("axes", []))]
    ones = {k: v for k, v in nxdata.items() if isinstance(v, h5py.Dataset) and v.ndim == 1}
    used, axes, notes = set(), [], []
    for dim, n in enumerate(signal.shape):
        want = names[dim] if dim < len(names) else None
        if want in ones and ones[want].shape[0] == n and want not in used:
            pick = want
        else:
            cands = [k for k, v in ones.items() if v.shape[0] == n and k not in used]
            if len(cands) != 1:
                raise ValueError("cannot resolve the axis of dimension %d (length %d); 'axes' names %r, candidates %r"
                                 % (dim, n, want, cands))
            pick = cands[0]
            notes.append("axis %d: 'axes' attribute names %r, which is %s; used %r, the only 1D dataset of length %d"
                         % (dim, want, "missing" if want not in ones else "of another length", pick, n))
        used.add(pick)
        axes.append(pick)
    return axes, notes


def convert(src, dst, doi, license_id, md5=None):
    transforms = []
    with h5py.File(src, "r") as f:
        entry = f["entry"]
        nxdata = entry["data"]
        sig_name = text(nxdata.attrs.get("signal", "data"))
        signal = nxdata[sig_name]
        data = np.asarray(signal[()], dtype=np.float64)
        ax_names, notes = resolve_axes(nxdata, signal)
        transforms += notes
        axes = []
        for nm in ax_names:
            ds = nxdata[nm]
            unit = text(ds.attrs.get("units"))
            axes.append({"src": nm, "unit_src": unit, "values": np.asarray(ds[()], dtype=np.float64)})
        meta = scalar_metadata(entry)
        definition = meta.get("definition")
        title = meta.get("entry_title") or meta.get("title") or ""

    for a in axes:
        a["kind"] = classify(a["src"], a["unit_src"])
    data, axes, notes = order_axes(data, axes)
    transforms += notes
    integer = is_integer_valued(data)
    label = "counts" if integer else "intensity"
    source = {
        "converter": "nxmpes_to_simarpes.py " + VERSION,
        "dataset_doi": doi, "license": license_id,
        "original_file": src.split("/")[-1], "original_md5": md5,
        "nexus_definition": definition, "title": title,
        "signal": sig_name, "source_axes": [a["src"] for a in axes],
        "source_axis_units": [a["unit_src"] for a in axes],
        "integer_valued": integer, "transformations": transforms, "nexus_metadata": meta,
    }
    summary = ("%s | %s | doi:%s | %s" % (title, source["original_file"], doi, license_id))[:238]
    write(dst, data, axes, title, summary, source, label)
    return source


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("src")
    p.add_argument("dst")
    p.add_argument("--doi", required=True)
    p.add_argument("--license", required=True)
    p.add_argument("--md5")
    a = p.parse_args(argv)
    md5 = a.md5 or hashlib.md5(open(a.src, "rb").read()).hexdigest()
    s = convert(a.src, a.dst, a.doi, a.license, md5)
    print(json.dumps({k: s[k] for k in ("original_file", "source_axes", "integer_valued", "transformations")}))


if __name__ == "__main__":
    sys.exit(main())
