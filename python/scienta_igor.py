#!/usr/bin/env python3
"""Convert Scienta SES Igor files (.ibw, .pxt) into the simarpes HDF5 layout.

Reads every wave of the file with igor2 (the reader ERLabPy also uses):
  - the axes from Igor's wave scaling (value = sfB + sfA * index, per dimension);
  - the axis names and units from the wave's dimension units ("Kinetic Energy [eV]",
    "Y-Scale [deg]", ...); where the file has none (e.g. ALS MERLIN), dimension 0 is the
    energy (kinetic or binding, from the note's "Energy Scale"), dimension 1 the detector
    angle, dimension 2 the scanned axis;
  - the wave note, SES ("[SES]" sections, key=value) or BCS style, kept whole as metadata,
    with the keys the certification app needs pulled out (detector mode, number of sweeps,
    step time, acquisition mode, pass energy, lens mode, photon energy, detector window).
Values are copied unchanged; axes made ascending (see simarpes_h5.py). The energy keeps
the source's reference: E_kin for kinetic, E_bin for binding energy.

Usage:
  python3 scienta_igor.py IN.ibw|IN.pxt OUT.h5 [--doi DOI] [--license ID]
A .pxt holding several waves gives OUT_<wave>.h5 for each.
Needs numpy, igor2 (pip install igor2) and Node.js.
"""
import argparse
import hashlib
import json
import os
import re
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from simarpes_h5 import ascii, is_integer_valued, order_axes, write  # noqa: E402

VERSION = "1.0.0"
KEYS = {  # certification-relevant note keys -> metadata names
    "DetectorMode": "detector_mode", "Detector Mode": "detector_mode",
    "Number of Sweeps": "n_sweeps", "Step Time": "step_time_ms",
    "Acquisition Mode": "acquisition_mode", "Pass Energy": "pass_energy_eV",
    "Lens Mode": "lens_mode", "Excitation Energy": "photon_energy_eV",
    "Energy Scale": "energy_scale", "Energy Step": "energy_step_eV",
    "Detector First X-Channel": "detector_first_x", "Detector Last X-Channel": "detector_last_x",
    "Detector First Y-Channel": "detector_first_y", "Detector Last Y-Channel": "detector_last_y",
    "Number of Slices": "n_slices", "Instrument": "instrument", "Region Name": "region_name",
    "Date": "date", "Time": "time",
}


def load_waves(path):
    """[(wave name, wave dict)] for an .ibw or every wave of a .pxt."""
    ext = os.path.splitext(path)[1].lower()
    if ext == ".ibw":
        import igor2.binarywave as bw
        w = bw.load(path)["wave"]
        return [(w["wave_header"]["bname"].decode("latin-1"), w)]
    if ext in (".pxt", ".pxp"):
        import igor2.packed as pk
        _, fs = pk.load(path)
        out = []

        def walk(rec):
            if isinstance(rec, dict):
                for v in rec.values():
                    walk(v)
            elif hasattr(rec, "wave"):
                w = rec.wave["wave"]
                out.append((w["wave_header"]["bname"].decode("latin-1"), w))
        walk(fs)
        return out
    raise ValueError("not an Igor binary wave or packed file: " + path)


def parse_note(raw):
    """Wave note -> {section: {key: value}} (keys before any section go under '')."""
    text = raw.decode("latin-1") if isinstance(raw, bytes) else str(raw)
    sec, out = "", {"": {}}
    for line in re.split(r"[\r\n]+", text):
        line = line.strip()
        if not line:
            continue
        m = re.match(r"^\[(.+)\]$", line)
        if m:
            sec = m.group(1).strip()
            out.setdefault(sec, {})
            continue
        if "=" in line:
            k, v = line.split("=", 1)
            out.setdefault(sec, {})[k.strip()] = v.strip()
        elif line.isupper() and len(line) < 40:   # BCS style section words (USER, SPECTROMETER, ...)
            sec = line
            out.setdefault(sec, {})
    return out


def number(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return v


def dim_labels(w, ndim):
    """[(name, unit)] from the wave's dimension units, or [] if it has none."""
    du = w.get("dimension_units") or b""
    du = du.decode("latin-1") if isinstance(du, bytes) else str(du)
    pairs = [(n.strip(), u.strip()) for n, u in re.findall(r"([^\[\]]+?)\s*\[([^\]]*)\]", du)]
    return pairs if len(pairs) >= ndim else []


def convert_wave(name, w, src, dst, doi, license_id, md5):
    data = np.asarray(w["wData"], dtype=np.float64)
    if data.ndim not in (2, 3):
        raise ValueError("wave %s has %d dimensions; only 2D and 3D are converted" % (name, data.ndim))
    h = w["wave_header"]
    note = parse_note(w.get("note", b""))
    flat = {k: v for sec in note.values() for k, v in sec.items()}
    labels = dim_labels(w, data.ndim)
    notes = []
    if not labels:
        scale = flat.get("Energy Scale", "Kinetic")
        labels = [("%s Energy" % scale, "eV"), ("Y-Scale", "deg"), ("Scan", "deg")][:data.ndim]
        notes.append("the file names no axes; assumed dimension 0 = %s energy (from the note), 1 = detector angle, 2 = scanned axis" % scale)
    axes = []
    for d in range(data.ndim):
        nm, unit = labels[d]
        vals = float(h["sfB"][d]) + float(h["sfA"][d]) * np.arange(data.shape[d])
        kind = "energy" if d == 0 or "energy" in nm.lower() else ("angle" if d == 1 else "scan")
        ax = {"src": nm, "unit_src": unit, "kind": kind, "values": vals}
        if kind == "angle":
            ax["detector"] = True
        axes.append(ax)
    data, axes, order_notes = order_axes(data, axes)
    notes += order_notes
    integer = is_integer_valued(data)
    meta = {KEYS[k]: number(v) for k, v in flat.items() if k in KEYS}
    title = flat.get("Region Name") or flat.get("Spectrum Name") or name
    source = {
        "converter": "scienta_igor.py " + VERSION,
        "source_format": "scienta-igor", "dataset_doi": doi, "license": license_id,
        "original_file": os.path.basename(src), "original_md5": md5, "wave": name, "title": title,
        "source_axes": [a["src"] for a in axes], "source_axis_units": [a["unit_src"] for a in axes],
        "integer_valued": integer, "transformations": notes,
        "certification_metadata": meta, "note": note,
    }
    summary = ("%s | %s | %s" % (title, os.path.basename(src), "doi:" + doi if doi else "no DOI"))[:238]
    write(dst, data, axes, title, summary, source, "counts" if integer else "intensity")
    return source


def convert(src, dst, doi="", license_id="", md5=None):
    md5 = md5 or hashlib.md5(open(src, "rb").read()).hexdigest()
    waves = [(n, w) for n, w in load_waves(src) if np.asarray(w["wData"]).ndim in (2, 3)]
    if not waves:
        raise ValueError("no 2D or 3D wave in " + src)
    results = []
    for n, w in waves:
        out = dst if len(waves) == 1 else "%s_%s.h5" % (os.path.splitext(dst)[0], re.sub(r"[^A-Za-z0-9_-]", "_", n))
        results.append((out, convert_wave(n, w, src, out, doi, license_id, md5)))
    return results


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("src")
    p.add_argument("dst")
    p.add_argument("--doi", default="")
    p.add_argument("--license", default="")
    a = p.parse_args(argv)
    for out, s in convert(a.src, a.dst, a.doi, a.license):
        print(out, json.dumps({k: s[k] for k in ("wave", "source_axes", "integer_valued", "transformations")}))


if __name__ == "__main__":
    sys.exit(main())
