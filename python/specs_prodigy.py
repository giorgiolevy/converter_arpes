#!/usr/bin/env python3
"""Convert SPECS Prodigy files (.sp2 detector images, .xy exports) into the simarpes HDF5 layout.

.sp2 ("SPECS P2 Imagefile"): a text header of "# key = value" lines in [sections], a line
"nx ny n3", then nx * ny values, angle-major (ny rows of nx energy channels). The axes come
from "X Range" (kinetic energy) and "Y Range" (angle). These ranges are taken as the outer
edges of the channel grid and the axes as channel centres; this is an assumption, recorded
in the file's provenance. The values are written unchanged (counts in single-event
detection). Header sections are kept whole.

.xy (Prodigy "XY-Serializer" export): a global header, then for each cycle an optional
'# Parameter: "name [unit]" = value' (the scanned quantity of a map) and curves, one per
non-energy ordinate (detector angle), each a column of energies and values. One cycle
gives a 2D cut [angle, energy]; several cycles a 3D map [scan, angle, energy]. Values are
written unchanged in the export's unit (usually counts per second, averaged over scans): the
provenance records that unit, the dwell time and the number of scans, which the certification
app needs to turn rates back into counts. Several regions in one file give OUT_<n>.h5.

Usage:
  python3 specs_prodigy.py IN.sp2|IN.xy OUT.h5 [--doi DOI] [--license ID]
Needs numpy and Node.js.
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


def number(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return v


# ---------------------------------------------------------------- .sp2
def read_sp2(path):
    head, sec, dims, vals = {"": {}}, "", None, []
    with open(path, encoding="latin-1") as fh:
        for line in fh:
            s = line.strip()
            if not s:
                continue
            if s.startswith("#"):
                body = s[1:].strip()
                m = re.match(r"^\[(.+)\]$", body)
                if m:
                    sec = m.group(1).strip()
                    head.setdefault(sec, {})
                elif "=" in body:
                    k, v = body.split("=", 1)
                    v = v.split(" # ")[0].strip().strip('"')   # drop trailing unit comments
                    head.setdefault(sec, {})[k.strip()] = v
                continue
            if s == "P2":
                continue
            if dims is None:
                dims = [int(x) for x in s.split()]
                continue
            vals.append(float(s))
    if dims is None:
        raise ValueError("no dimension line in " + path)
    nx, ny = dims[0], dims[1]
    if len(vals) != nx * ny:
        raise ValueError("expected %d values (%d x %d), found %d" % (nx * ny, nx, ny, len(vals)))
    return head, dims, np.asarray(vals).reshape(ny, nx)


def edges_to_centres(lo, hi, n):
    step = (hi - lo) / n
    return lo + step * (np.arange(n) + 0.5)


def convert_sp2(src, dst, doi, license_id, md5):
    head, dims, data = read_sp2(src)
    flat = {k: v for sec in head.values() for k, v in sec.items()}
    rng = lambda key: [float(x) for x in re.findall(r"-?[0-9]+\.?[0-9]*(?:[eE][-+]?[0-9]+)?", flat[key])][:2]
    ex, ay = rng("X Range"), rng("Y Range")
    ny, nx = data.shape
    xlab, ylab = flat.get("X Label", "Kinetic Energy"), flat.get("Y Label", "angle")
    axes = [{"src": ylab, "unit_src": "deg", "kind": "angle", "detector": True, "values": edges_to_centres(ay[0], ay[1], ny)},
            {"src": xlab, "unit_src": "eV", "kind": "energy", "values": edges_to_centres(ex[0], ex[1], nx)}]
    notes = ["X Range %r and Y Range %r taken as outer edges of the %d x %d channel grid; axes are channel centres (assumption)" % (ex, ay, nx, ny),
             "third number of the dimension line (%s) not interpreted" % (dims[2:] or "none")]
    data, axes, order_notes = order_axes(data, axes)
    notes += order_notes
    integer = is_integer_valued(data)
    meta = {
        "detector_mode": flat.get("BgMode"), "lens_mode": flat.get("lensmode") or flat.get("Lens Mode"),
        "pass_energy_eV": number(flat.get("Ep")), "kinetic_energy_eV": number(flat.get("Ek")),
        "integration_time_s": number(flat.get("integration_time")), "total_integration_time_s": number(flat.get("total_integration_time")),
        "n_accumulated_images": number(flat.get("numOfAccImages")), "count_rate_cps": number(flat.get("Count Rate [cps]")),
        "detector_voltage_V": number(flat.get("DetectorVoltage [V]")), "screen_voltage_V": number(flat.get("ScreenVoltage [V]")),
        "analyzer": flat.get("Analyzer Model"), "camera": flat.get("Detector"),
        "camera_size_px": [number(flat.get("SIZE_X")), number(flat.get("SIZE_Y"))],
        "entrance_slit": flat.get("entranceSlit"), "work_function_eV": number(flat.get("WF")),
        "value_unit": "counts" if integer else "unknown",
    }
    if not integer and "Single Event" in str(flat.get("BgMode", "")):
        meta["value_unit"] = "counts, resampled onto the energy-angle grid (fractional; sums keep the counts)"
        notes.append("single-event counts redistributed by Prodigy's image correction onto %d x %d channels from a %s x %s camera: "
                     "values are fractional, so statistics need sums over regions" % (nx, ny, flat.get("SIZE_X"), flat.get("SIZE_Y")))
    title = os.path.splitext(os.path.basename(src))[0]
    source = {"converter": "specs_prodigy.py " + VERSION, "source_format": "specs-sp2", "dataset_doi": doi, "license": license_id,
              "original_file": os.path.basename(src), "original_md5": md5, "title": title,
              "source_axes": [a["src"] for a in axes], "source_axis_units": [a["unit_src"] for a in axes],
              "integer_valued": integer, "transformations": notes, "certification_metadata": meta, "header": head}
    summary = ("%s | %s | %s" % (title, os.path.basename(src), "doi:" + doi if doi else "no DOI"))[:238]
    write(dst, data, axes, title, summary, source, "counts" if integer else "intensity")
    return [(dst, source)]


# ---------------------------------------------------------------- .xy
def read_xy(path):
    """Regions: [{'head': {...}, 'cycles': [{'param': (name, unit, value)|None, 'scans': n,
    'curves': [(ordinate, energies, values)]}]}]."""
    regions, region, cycle, curve = [], None, None, None
    export = {}

    def close_curve():
        nonlocal curve
        if curve is not None and cycle is not None:
            cycle["curves"].append((curve[0], np.asarray(curve[1]), np.asarray(curve[2])))
        curve = None

    with open(path, encoding="latin-1") as fh:
        for line in fh:
            s = line.rstrip("\n").strip()
            if not s:
                continue
            if s.startswith("#"):
                body = s[1:].strip()
                if body.startswith("Region:"):
                    close_curve()
                    region = {"head": {"Region": body.split(":", 1)[1].strip()}, "cycles": []}
                    regions.append(region)
                    cycle = None
                    continue
                m = re.match(r"^Cycle:\s*(\d+)\s*,\s*Curve:\s*(\d+)", body)
                if m:
                    close_curve()
                    curve = [None, [], []]
                    continue
                m = re.match(r"^Cycle:\s*(\d+)\s*$", body)
                if m:
                    close_curve()
                    cycle = {"param": None, "scans": None, "curves": []}
                    region["cycles"].append(cycle)
                    continue
                m = re.match(r'^Parameter:\s*"(.+?)\s*(?:\[(.*?)\])?"\s*=\s*(\S+)', body)
                if m and cycle is not None:
                    cycle["param"] = (m.group(1), m.group(2) or "", float(m.group(3)))
                    continue
                if body.startswith("Number of Scans:") and cycle is not None:
                    cycle["scans"] = number(body.split(":", 1)[1].strip())
                    continue
                if body.startswith("NonEnergyOrdinate:") and curve is not None:
                    curve[0] = float(body.split(":", 1)[1])
                    continue
                if ":" in body:
                    k, v = body.split(":", 1)
                    if region is None:
                        export[k.strip()] = v.strip()
                    elif cycle is None:
                        region["head"][k.strip()] = v.strip()
                continue
            if curve is not None:
                e, v = s.split()[:2]
                curve[1].append(float(e))
                curve[2].append(float(v))
    close_curve()
    return export, regions


def convert_xy(src, dst, doi, license_id, md5):
    export, regions = read_xy(src)
    results = []
    for ir, reg in enumerate(regions):
        cycles = [c for c in reg["cycles"] if c["curves"]]
        e0 = cycles[0]["curves"][0][1]
        for c in cycles:
            for ordv, e, v in c["curves"]:
                if len(e) != len(e0) or np.max(np.abs(e - e0)) > 1e-6 * max(1.0, np.max(np.abs(e0))):
                    raise ValueError("region %s: curves have different energy grids" % reg["head"].get("Region"))
        ords = np.array([o for o, _, _ in cycles[0]["curves"]])
        cube = np.array([[v for _, _, v in c["curves"]] for c in cycles])        # [cycle, curve, energy]
        h = reg["head"]
        lens = h.get("Analyzer Lens", "")
        notes = ["non-energy ordinate unit not stated in the file; taken as deg (angle-resolving lens '%s') (assumption)" % lens]
        axes_e = {"src": "Kinetic Energy" if "Kinetic" in export.get("Energy Axis", "Kinetic") else "Binding Energy",
                  "unit_src": "eV", "kind": "energy", "values": e0}
        axes_a = {"src": "NonEnergyOrdinate", "unit_src": "deg", "kind": "angle", "detector": True, "values": ords}
        if len(cycles) == 1:
            data, axes = cube[0], [axes_a, axes_e]
        else:
            p = [c["param"] for c in cycles]
            if any(x is None for x in p):
                raise ValueError("region %s: several cycles but no scan parameter" % h.get("Region"))
            unit = p[0][1].replace("\u00b0", "deg").replace("\xb0", "deg")
            data, axes = cube, [{"src": p[0][0], "unit_src": unit, "kind": "scan", "values": np.array([x[2] for x in p])}, axes_a, axes_e]
        data, axes, order_notes = order_axes(data, axes)
        notes += order_notes
        integer = is_integer_valued(data)
        rate = export.get("Count Rate", "")
        meta = {"value_unit": "counts/s" if "per Second" in rate else (rate or "unknown"),
                "dwell_time_s": number(h.get("Dwell Time")), "n_scans": [c["scans"] for c in cycles] if len(cycles) > 1 else cycles[0]["scans"],
                "scan_mode": h.get("Scan Mode"), "lens_mode": lens, "slit": h.get("Analyzer Slit"),
                "pass_energy_eV": number(h.get("Pass Energy")), "photon_energy_eV": number(h.get("Excitation Energy")),
                "detector_voltage_V": number(h.get("Detector Voltage")), "work_function_eV": number(h.get("Eff. Workfunction")),
                "acquisition_date": h.get("Acquisition Date"), "separate_scan_data": export.get("Separate Scan Data")}
        if meta["value_unit"] == "counts/s":
            notes.append("values are counts per second as exported; counts = value x dwell time x number of scans if Prodigy averaged the scans (to be confirmed by the user)")
        title = h.get("Region") or os.path.splitext(os.path.basename(src))[0]
        out = dst if len(regions) == 1 else "%s_%d.h5" % (os.path.splitext(dst)[0], ir + 1)
        source = {"converter": "specs_prodigy.py " + VERSION, "source_format": "specs-xy", "dataset_doi": doi, "license": license_id,
                  "original_file": os.path.basename(src), "original_md5": md5, "title": title,
                  "source_axes": [a["src"] for a in axes], "source_axis_units": [a["unit_src"] for a in axes],
                  "integer_valued": integer, "transformations": notes, "certification_metadata": meta,
                  "export_settings": export, "region_header": h}
        summary = ("%s | %s | %s" % (title, os.path.basename(src), "doi:" + doi if doi else "no DOI"))[:238]
        write(out, data, axes, title, summary, source, "counts" if integer else "intensity")
        results.append((out, source))
    return results


def convert(src, dst, doi="", license_id="", md5=None):
    md5 = md5 or hashlib.md5(open(src, "rb").read()).hexdigest()
    ext = os.path.splitext(src)[1].lower()
    if ext == ".sp2":
        return convert_sp2(src, dst, doi, license_id, md5)
    if ext == ".xy":
        return convert_xy(src, dst, doi, license_id, md5)
    raise ValueError("not a .sp2 or .xy file: " + src)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("src")
    p.add_argument("dst")
    p.add_argument("--doi", default="")
    p.add_argument("--license", default="")
    a = p.parse_args(argv)
    for out, s in convert(a.src, a.dst, a.doi, a.license):
        print(out, json.dumps({k: s[k] for k in ("source_axes", "integer_valued", "transformations")}))


if __name__ == "__main__":
    sys.exit(main())
