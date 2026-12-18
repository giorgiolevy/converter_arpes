"""Shared output side of the converters: axis order, axis labels and writing in the
simarpes HDF5 layout through simarpes' own writer (vendor/h5w.js, via h5w_write.js).

Each converter reads its format and hands over
    data   : numpy array, 2D or 3D, any order
    axes   : one dict per dimension of data, in data's order:
             {"src": name in the source, "unit_src": unit in the source,
              "kind": "energy" | "momentum" | "angle" | "scan" | "delay" | "other",
              "values": 1D array, optional "label": (label, name, unit) to override,
              optional "detector": True for the axis along the detector (not scanned)}
and write() chooses the output order, makes axes ascending and writes the file.

Output order (slowest first), as simarpes:
  2D        [energy, other]                      -> Data2d [y, x]
  3D delay  [delay, energy, other]               -> DATA [z, y, x]
  3D other  [energy, ky, kx] when both are named; else [energy, scanned axis, detector axis];
            else [energy] + the rest in source order.
"""
import json
import os
import shutil
import subprocess
import tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))


def ascii(s):
    """simarpes' writer stores ASCII; anything else (e.g. the "o" of Angstrom) becomes '?'."""
    return str(s).encode("ascii", "replace").decode("ascii")


def classify(name, unit):
    n, u = name.lower(), (unit or "").lower()
    if "delay" in n or u in ("fs", "ps"):
        return "delay"
    if "energy" in n or u == "ev":
        return "energy"
    if "angst" in u or "1/a" in u or n.endswith(("kx", "ky")) or "k_par" in n:
        return "momentum"
    if "angle" in n or "degree" in u or u == "deg":
        return "angle"
    return "other"


def axis_info(a):
    """(label, name, unit) of an axis dict."""
    if a.get("label"):
        return tuple(a["label"])
    n, kind, unit = a["src"].lower(), a["kind"], a.get("unit_src")
    if kind == "energy":
        if "kinetic" in n:
            return "E_kin", "E_kin", "eV"
        if "binding" in n:
            return "E_bin", "E_bin", "eV"
        # the energy reference is the one of the source file; it is not changed here
        return "E", "E", "eV"
    if kind == "momentum":
        lab = "ky" if n.endswith("ky") else ("kx" if n.endswith("kx") else "k_par")
        return lab, lab, "1/A"
    if kind == "angle":
        return "angle", "angle", "deg"
    if kind == "scan":
        return a["src"], a["src"], unit or ""
    if kind == "delay":
        return "delay", "pump-probe delay", "fs"
    return a["src"], a["src"], unit or ""


def order_axes(data, axes):
    """Transpose to the output order and make every axis ascending. Returns data, axes, notes."""
    notes = []
    if data.ndim not in (2, 3):
        raise ValueError("only 2D and 3D data are supported, got shape %r" % (data.shape,))
    if len(axes) != data.ndim or any(len(a["values"]) != n for a, n in zip(axes, data.shape)):
        raise ValueError("axes do not match the data shape %r" % (data.shape,))
    kinds = [a["kind"] for a in axes]
    if "energy" not in kinds:
        raise ValueError("no energy axis among %r" % kinds)
    ie = kinds.index("energy")
    if data.ndim == 2:
        order = [ie, 1 - ie]
    elif "delay" in kinds:
        idl = kinds.index("delay")
        order = [idl, ie, [i for i in range(3) if i not in (idl, ie)][0]]
    else:
        rest = [i for i in range(3) if i != ie]
        ky = [i for i in rest if axes[i]["src"].lower().endswith("ky")]
        kx = [i for i in rest if axes[i]["src"].lower().endswith("kx")]
        det = [i for i in rest if axes[i].get("detector")]
        if ky and kx:
            order = [ie, ky[0], kx[0]]
        elif len(det) == 1:
            order = [ie, [i for i in rest if i != det[0]][0], det[0]]
        else:
            order = [ie] + rest
    if order != list(range(data.ndim)):
        notes.append("transposed source dimensions %r -> output order %r (source axes %r)"
                     % (list(range(data.ndim)), order, [axes[i]["src"] for i in order]))
    data = np.transpose(data, order)
    axes = [dict(axes[i]) for i in order]
    for d, a in enumerate(axes):
        v = np.asarray(a["values"], dtype=np.float64)
        if v.size > 1 and v[0] > v[-1]:
            data = np.flip(data, axis=d)
            v = v[::-1].copy()
            notes.append("axis %s (%s) was descending; reversed it and the data along it" % (d, a["src"]))
        if v.size > 1 and np.any(np.diff(v) <= 0):
            notes.append("WARNING: axis %s (%s) is not monotonic" % (d, a["src"]))
        a["values"] = v
    return data, axes, notes


def is_integer_valued(data):
    return bool(np.all(np.isfinite(data)) and np.all(data == np.round(data)))


def write(dst, data, axes, title, summary, source, label):
    """Write data (already in output order, axes ascending) in the simarpes layout.
    source: dict, stored as JSON in the root attribute 'source' (2D) or dataset SOURCE (3D)."""
    src_json = json.dumps(source, ensure_ascii=True)  # ASCII-only, as H5W requires
    workdir = tempfile.mkdtemp(prefix="tosim_")

    def num(arr, dtype, attrs=None):
        tmp = tempfile.NamedTemporaryFile(suffix=".bin", delete=False, dir=workdir)
        np.ascontiguousarray(arr, dtype="<f8" if dtype == "f64" else "<f4").tofile(tmp)
        tmp.close()
        node = {"type": "dataset", "dtype": dtype, "shape": list(arr.shape), "bin": tmp.name, "binType": dtype}
        if attrs:
            node["attrs"] = attrs
        return node

    def string(v):
        return {"type": "dataset", "dtype": "str", "data": ascii(v)}

    try:
        if data.ndim == 2:
            (ylab, yname, yunit), (xlab, xname, xunit) = [axis_info(a) for a in axes]
            kids = {
                "Data2d": num(data, "f64", {"name": ascii(title[:200] or "converted"), "metadata": ascii(summary),
                                            "label": label}),
                "XAXIS": num(axes[1]["values"], "f32", {"xlabel": ascii(xlab), "xunit": ascii(xunit), "xname": ascii(xname)}),
                "YAXIS": num(axes[0]["values"], "f32", {"ylabel": ascii(ylab), "yunit": ascii(yunit), "yname": ascii(yname)}),
            }
            tree = {"type": "group", "attrs": {"source": src_json}, "children": kids}
        else:
            kids = {"DATA": num(data, "f32")}
            for key, a in zip("ZYX", axes):
                lab, name, unit = axis_info(a)
                kids[key + "AXIS"] = num(a["values"], "f32")
                kids[key + "NAME"] = string(name)
                kids[key + "LABEL"] = string(lab)
                kids[key + "UNIT"] = string(unit)
            kids["NAME"] = string(title[:200] or "converted")
            kids["LABEL"] = string(label)
            kids["METADATA"] = string(summary)
            kids["SOURCE"] = string(src_json)
            tree = {"type": "group", "children": kids}
        spec = os.path.join(workdir, "spec.json")
        with open(spec, "w") as fh:
            json.dump(tree, fh)
        subprocess.run(["node", os.path.join(HERE, "h5w_write.js"), spec, dst], check=True)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
