# converter_arpes

Converts ARPES files into the simarpes HDF5 layout (the format of simarpes, dataviewer and
the 3D Data Viewer), in the browser (`index.html`) or from Python (`python/`). Both
implement the same rules and are tested against each other.

## In the browser

Open `index.html`. Choose the source format (or let the extension decide), add files or a
whole folder (or drop them), see every dataset found with a preview, its shape, axes and
notes, tick the ones to convert, and convert: one file downloads; several go into a folder
you choose (Chrome, Edge) or one zip. Files are read in the browser and never uploaded.
Reading NeXus/HDF5 loads h5wasm from cdn.jsdelivr.net the first time.

| from | files | datasets found |
|---|---|---|
| NeXus NXmpes | `.nxs`, `.h5` | the `entry/data` signal |
| Scienta SES, Igor | `.ibw`, `.pxt` | every 2D or 3D wave |
| SPECS detector image | `.sp2` | the image |
| SPECS Prodigy export | `.xy` | each region (a cut, or a map over a scanned parameter) |

Target: the simarpes HDF5 layout only. 2D: `Data2d` [energy, angle or k] + `XAXIS`/`YAXIS`;
3D: `DATA` [energy, scan or ky, angle or kx] (or [delay, energy, k] for pump-probe) + axes and
names, written by simarpes' own HDF5 writer (`vendor/h5w.js`, verbatim).

## Rules (both implementations)

- Values are never changed. Axes are made ascending (data reversed with them) and put in
  simarpes' order. Energy keeps its source reference: `E_kin`, `E_bin`, or `E`.
- What a file does not state is assumed, shown on the page as notes and kept in the output's
  provenance (`source` attribute or `SOURCE` dataset, JSON): e.g. axis order of Igor waves
  without axis names (ALS MERLIN); `.sp2` ranges taken as channel-grid edges; the `.xy`
  ordinate unit (degrees); `.xy` values in counts per second.
- The provenance also holds what certification needs (`certification_metadata`): detector
  mode, sweeps or scans, dwell or step time, pass energy, lens mode, detector window, units.

## From Python

```
python3 python/nxmpes_to_simarpes.py IN.nxs OUT.h5 --doi DOI --license ID
python3 python/scienta_igor.py IN.ibw|IN.pxt OUT.h5        # pip install igor2
python3 python/specs_prodigy.py IN.sp2|IN.xy OUT.h5
```
Needs numpy, h5py (NeXus), igor2 (Igor) and Node.js (the writer). arpesrepo builds its
converted data with these (`tools/build.py` there, with this repository cloned beside it).

## Layout and build

`js/conv-core.js` (reading and rules, no page code), `js/page.html` (the page) and
`vendor/h5w.js` are the sources; `python tools/build_index.py` inlines them into
`index.html`. `python/` holds the Python converters and their shared output module.

## Tests

```
python3 tests/test_vendor_converters.py     # Python vs ERLabPy, header count rate, plain parse (22 checks)
node tests/js_convert.js tests/.out_js tests/.fixtures/*.{ibw,pxt,sp2,xy}
python3 tests/compare_outputs.py tests/.out tests/.out_js           # JS vs Python, 9 files
python3 tests/check_index.py                # index.html holds the current core and writer
node tests/page_test.js                     # the page in jsdom: list, select, convert to zip
npm install --prefix tests h5wasm@0.7.8 jsdom@24.1.3   # once
```
Sample files are fetched at pinned commits (`tests/vendor_fixtures.json`) and never
committed. NeXus is checked the same way on arpesrepo's 30 originals (JS vs Python).
JS and Python files are equal in every dataset, attribute and value; the provenance JSON is
equal as data, though not byte for byte (Python writes `", "` and `5.0`, JavaScript `","`
and `5`). Last run (2026-12-17): 22/22 Python checks, 39/39 files equal, page test 11/11.
