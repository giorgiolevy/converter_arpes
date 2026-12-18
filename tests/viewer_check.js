/* Open every converted file with the readers of the investigator's viewers.
   - 2D files: the HDF5Parser of github.com/giorgiolevy/dataviewer (index.html,
     <script id="hdf5-parser-src">), run in a vm sandbox as simarpes' compat
     tests do. The viewer must find Data2d with the right shape, XAXIS/YAXIS,
     the labels, and the same values as h5py.
   - 3D files: h5wasm, the library sliceviewer3d loads; it must list a 3D
     numeric dataset DATA and the ZAXIS/YAXIS/XAXIS vectors of matching length.
   Usage: node tests/viewer_check.js /path/to/dataviewer/index.html
   (npm install --prefix tests h5wasm once). */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { execFileSync } = require('child_process');
const ROOT = path.dirname(__dirname);
let fails = 0;
const fail = m => { fails++; console.log('FAIL', m); };

function loadParser(htmlFile) {
  const html = fs.readFileSync(htmlFile, 'utf8');
  const m = html.match(/<script id="hdf5-parser-src">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('no hdf5-parser-src script in ' + htmlFile);
  const ctx = { console, Uint8Array, DataView, Float64Array, Float32Array, Int8Array, Int16Array, Int32Array,
    Uint16Array, Uint32Array, BigInt, Math, Error, String, Number, Object, Array, Promise, Map, Set, JSON,
    self: {}, postMessage() {}, TextDecoder };
  vm.createContext(ctx);
  vm.runInContext(m[1] + '\n;this.HDF5Parser = HDF5Parser;', ctx);
  return ctx.HDF5Parser;
}

function h5pySum(file, ds) {
  const py = 'import h5py,sys,numpy as np; f=h5py.File(sys.argv[1],"r"); a=f[sys.argv[2]][()]; print(repr(float(np.sum(a, dtype=np.float64))), a.shape[0], a.shape[1])';
  return execFileSync('python3', ['-c', py, file, ds]).toString().trim().split(' ');
}

async function main() {
  const dvHtml = process.argv[2];
  const HDF5Parser = loadParser(dvHtml);
  const h5wasm = await import(require('url').pathToFileURL(path.join(__dirname, 'node_modules', 'h5wasm', 'dist', 'node', 'hdf5_hl.js')).href);
  await h5wasm.ready;
  const files = [];
  const base = process.argv[3] ? path.resolve(process.argv[3]) : path.join(ROOT, "converted");
  for (const f of (process.argv[3] ? fs.readdirSync(base).filter(f => f.endsWith(".h5")).map(f => path.join(base, f)) : [])) files.push(f);
  if (!process.argv[3]) for (const d of fs.readdirSync(path.join(ROOT, "converted"))) {
    const dir = path.join(ROOT, 'converted', d);
    if (fs.statSync(dir).isDirectory()) for (const f of fs.readdirSync(dir)) if (f.endsWith('.h5')) files.push(path.join(dir, f));
  }
  for (const file of files.sort()) {
    const rel = path.relative(ROOT, file);
    const f = new h5wasm.File(file, 'r');
    const keys = f.keys();
    if (keys.includes('Data2d')) {
      const buf = fs.readFileSync(file);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
      let r;
      try {
        const p = new HDF5Parser(ab);
        r = typeof p.parse === 'function' ? p.parse() : p.extractData();
        if (r && typeof r.then === 'function') r = await r;
      } catch (e) { fail(rel + ' dataviewer: ' + e.message); f.close(); continue; }
      const [sum, ny, nx] = h5pySum(file, 'Data2d');
      let s = 0; for (const v of r.array.values) s += v;
      const ok = r.array.dims[0] === +ny && r.array.dims[1] === +nx && r.xaxis.values.length === +nx &&
        r.yaxis.values.length === +ny && Math.abs(s - +sum) <= 1e-9 * Math.abs(+sum) + 1e-12;
      if (!ok) fail(rel + ' dataviewer dims ' + r.array.dims + ' vs ' + ny + 'x' + nx + ', sum ' + s + ' vs ' + sum);
      else console.log('ok   dataviewer', rel, r.array.dims.join('x'), 'x:', r.xaxis.label, r.xaxis.unit, '| y:', r.yaxis.label, r.yaxis.unit);
    } else {
      const D = f.get('DATA');
      const sh = D ? D.shape : null;
      const ax = ['ZAXIS', 'YAXIS', 'XAXIS'].map(k => f.get(k));
      const ok = sh && sh.length === 3 && ax.every((a, i) => a && a.shape[0] === sh[i]) && ['ZNAME', 'YNAME', 'XNAME'].every(k => keys.includes(k));
      if (!ok) fail(rel + ' h5wasm: DATA ' + sh + ' keys ' + keys);
      else console.log('ok   h5wasm    ', rel, sh.join('x'), 'z:', f.get('ZNAME').value, 'y:', f.get('YNAME').value, 'x:', f.get('XNAME').value);
    }
    f.close();
  }
  console.log('viewer check: ' + files.length + ' files, ' + fails + ' failure(s)');
  process.exit(fails ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
