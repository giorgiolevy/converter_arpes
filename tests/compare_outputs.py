#!/usr/bin/env python3
"""Compare the JS converter's outputs with the Python converters' outputs, file by file.

Every dataset and attribute must match: names, dtypes, shapes, values exactly, string
attributes and string datasets exactly, and the provenance JSON (root attribute 'source'
or dataset SOURCE) equal as data, the 'converter' field aside, which names the program.
The provenance text itself is not byte-identical: Python's JSON writer adds spaces after
',' and ':' and writes whole floats as 5.0, JavaScript's does neither.
Usage: python3 tests/compare_outputs.py PYDIR JSDIR
"""
import json
import math
import os
import sys

import h5py
import numpy as np


def same(a, b, path):
    """Equality of parsed JSON, with Python's int/float and bool/0-1 treated as equal values."""
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a) != set(b):
            return "%s: keys differ: only python %s, only js %s" % (path, sorted(set(a) - set(b)), sorted(set(b) - set(a)))
        for k in a:
            r = same(a[k], b[k], path + "." + str(k))
            if r:
                return r
        return None
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return "%s: list lengths %d vs %d" % (path, len(a), len(b))
        for i, (x, y) in enumerate(zip(a, b)):
            r = same(x, y, "%s[%d]" % (path, i))
            if r:
                return r
        return None
    if isinstance(a, (int, float, bool)) and isinstance(b, (int, float, bool)):
        fa, fb = float(a), float(b)
        return None if (fa == fb or (math.isnan(fa) and math.isnan(fb))) else "%s: %r vs %r" % (path, a, b)
    return None if a == b else "%s: %r vs %r" % (path, a, b)


def load(path):
    out = {}
    with h5py.File(path, "r") as h:
        out["@root"] = {k: (v.decode() if isinstance(v, bytes) else v) for k, v in h.attrs.items()}
        for k, d in h.items():
            v = d[()]
            out[k] = (str(d.dtype), d.shape, v.decode() if isinstance(v, bytes) else v,
                      {a: (x.decode() if isinstance(x, bytes) else x) for a, x in d.attrs.items()})
    return out


def compare(pyf, jsf):
    P, J = load(pyf), load(jsf)
    errs = []
    if set(P) != set(J):
        return ["datasets differ: %s vs %s" % (sorted(P), sorted(J))]
    for k in P:
        if k == "@root":
            pa, ja = dict(P[k]), dict(J[k])
            ps, js = pa.pop("source", None), ja.pop("source", None)
            if pa != ja:
                errs.append("root attributes differ")
            if (ps is None) != (js is None):
                errs.append("root 'source' present in one only")
            elif ps is not None:
                a, b = json.loads(ps), json.loads(js)
                a.pop("converter", None), b.pop("converter", None)
                r = same(a, b, "source")
                if r:
                    errs.append(r)
            continue
        pd, jd = P[k], J[k]
        if k != "SOURCE" and (pd[0] != jd[0] or pd[1] != jd[1]):
            errs.append("%s: dtype/shape %s %s vs %s %s" % (k, pd[0], pd[1], jd[0], jd[1]))
            continue
        if k == "SOURCE":
            a, b = json.loads(pd[2]), json.loads(jd[2])
            a.pop("converter", None), b.pop("converter", None)
            r = same(a, b, "SOURCE")
            if r:
                errs.append(r)
        elif isinstance(pd[2], str):
            if pd[2] != jd[2]:
                errs.append("%s: %r vs %r" % (k, pd[2][:60], jd[2][:60]))
        elif not np.array_equal(pd[2], jd[2], equal_nan=True):
            errs.append("%s: values differ (max |diff| %g)" % (k, np.nanmax(np.abs(pd[2] - jd[2]))))
        if pd[3] != jd[3]:
            errs.append("%s: attributes differ %s vs %s" % (k, pd[3], jd[3]))
    return errs


def main():
    pydir, jsdir = sys.argv[1:3]
    files = sorted(f for f in os.listdir(pydir) if f.endswith(".h5"))
    fails = 0
    for f in files:
        jf = os.path.join(jsdir, f)
        if not os.path.exists(jf):
            print("FAIL %s: no JS output" % f)
            fails += 1
            continue
        errs = compare(os.path.join(pydir, f), jf)
        print(("ok   " if not errs else "FAIL ") + f + ("" if not errs else "  " + "; ".join(errs[:3])))
        fails += bool(errs)
    print("JS vs Python: %d files, %d differ" % (len(files), fails))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
