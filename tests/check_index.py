#!/usr/bin/env python3
"""index.html must hold js/conv-core.js and vendor/h5w.js verbatim (rebuild with tools/build_index.py)."""
import os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
html = open(os.path.join(ROOT, "index.html"), encoding="utf-8").read()
get = lambda i: re.search(r'<script id="%s">\n(.*?)\n</script>' % i, html, re.S).group(1)
ok = get("conv-core") == open(os.path.join(ROOT, "js/conv-core.js"), encoding="utf-8").read() and \
     get("simarpes-h5w") == open(os.path.join(ROOT, "vendor/h5w.js"), encoding="utf-8").read()
print("index.html inlines the current core and writer:", "ok" if ok else "FAIL (run tools/build_index.py)")
sys.exit(0 if ok else 1)
