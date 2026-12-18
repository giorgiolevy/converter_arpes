/* Convert files with the JS core exactly as index.html does (conv-core + simarpes' H5W).
   Usage: node tests/js_convert.js OUTDIR FILE [FILE ...]
   Needs h5wasm for NeXus input: npm install --prefix tests h5wasm@0.7.8 */
'use strict';
const fs = require('fs'), path = require('path'), url = require('url');
const ROOT = path.dirname(__dirname);
const ConvCore = require(path.join(ROOT, 'js', 'conv-core.js'));
const H5W = require(path.join(ROOT, 'vendor', 'h5w.js'));

(async () => {
  const [out, ...files] = process.argv.slice(2);
  fs.mkdirSync(out, { recursive: true });
  let h5wasm = null;
  try {
    h5wasm = await import(url.pathToFileURL(path.join(__dirname, 'node_modules', 'h5wasm', 'dist', 'node', 'hdf5_hl.js')).href);
    await h5wasm.ready;
  } catch (e) { /* only NeXus needs it */ }
  let fails = 0;
  for (const f of files) {
    try {
      const bytes = new Uint8Array(fs.readFileSync(f));
      const preps = ConvCore.read(f, bytes, { h5wasm, doi: process.env.DOI || '', license: process.env.LICENSE || '' });
      for (const p of preps) {
        const r = ConvCore.write(p, f, H5W);
        fs.writeFileSync(path.join(out, r.name), Buffer.from(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength));
        console.log('ok  ', r.name, JSON.stringify(ConvCore.describe(p).shape));
      }
    } catch (e) { fails++; console.log('FAIL', f, e.message); }
  }
  process.exit(fails ? 1 : 0);
})();
