# Vendored code

`h5w.js` is the HDF5 writer of simarpes, copied verbatim (unmodified) from the
`<script id="simarpes-h5w">` block of `index.html` in github.com/giorgiolevy/simarpes
at commit `9f9adc64233c284ad10179891e6b99253b706b42`.

sha256 of the copied text: `bd7c77d30742709660aca27966f56f013aed9be59735338751ef7bc03cef8908`

The Python converters (via python/h5w_write.js) and index.html write through it so that converted files are byte-for-byte the same
kind of HDF5 as simarpes' own exports (superblock v0, version-1 object headers in
one block, contiguous storage), which the dataviewer family reads. To update it,
re-copy the block from a newer simarpes commit and change the commit and hash here;
`tests/viewer_check.js` and `tests/verify_roundtrip.py` must pass afterwards.
