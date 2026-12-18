#!/usr/bin/env python3
"""Build index.html: js/page.html with js/conv-core.js and vendor/h5w.js inlined verbatim.
Run after changing any of the three; tests/check_index.py fails when index.html is stale."""
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
rd = lambda p: open(os.path.join(ROOT, p), encoding="utf-8").read()
page = rd("js/page.html").replace("/*@@CONV_CORE@@*/", rd("js/conv-core.js")).replace("/*@@H5W@@*/", rd("vendor/h5w.js"))
open(os.path.join(ROOT, "index.html"), "w", encoding="utf-8").write(page)
print("index.html", len(page), "bytes")
