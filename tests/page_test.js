/* Drive index.html in jsdom: choose sample files, check the table, convert to one zip,
   and check the zip holds one valid HDF5 file per selected dataset, equal to js_convert.js output.
   Needs: npm install --prefix tests jsdom@24.1.3 ; fixtures from test_vendor_converters.py.
   Usage: node tests/page_test.js */
'use strict';
const fs = require('fs'), path = require('path');
const { JSDOM } = require(path.join(__dirname, 'node_modules', 'jsdom'));
const ROOT = path.dirname(__dirname), FIX = path.join(__dirname, '.fixtures');
let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  (' + detail + ')' : '')); };

(async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true });
  const w = dom.window, doc = w.document;
  w.HTMLCanvasElement.prototype.getContext = () => ({ createImageData: (W, H) => ({ data: new Uint8ClampedArray(4 * W * H) }), putImageData() {} });
  let saved = [];
  w.URL.createObjectURL = (blob) => { saved.push(blob); return 'blob:test'; };
  w.URL.revokeObjectURL = () => {};
  const files = ['f0003.pxt', 'f_005_S001.pxt', 'lp.ibw', 'GrIr_111_20230410_1.sp2', 'BLGr_K_cut.xy', 'BLGr_GK_map.xy', 'notes.txt'];
  const list = files.map((n) => new w.File([n === 'notes.txt' ? 'x' : fs.readFileSync(path.join(FIX, n))], n));
  const input = doc.getElementById('files');
  Object.defineProperty(input, 'files', { value: list, configurable: true });
  input.dispatchEvent(new w.Event('change'));
  const rows = () => doc.querySelectorAll('#tbl tbody tr');
  for (let t = 0; t < 600 && rows().length < 6; t++) await new Promise((r) => setTimeout(r, 50));
  check('six datasets listed (the .txt file skipped)', rows().length === 6, rows().length + ' rows');
  const texts = Array.from(rows()).map((r) => r.textContent);
  check('a 3D map shows its three axes', texts.some((t) => /polar/.test(t) && /E_kin/.test(t)));
  check('binding energy labelled E_bin', texts.some((t) => /E_bin/.test(t)));
  check('no row shows an error', !doc.querySelector('#tbl .err'));
  // untick one, convert the rest into one zip
  rows()[0].querySelector('input').click();
  doc.getElementById('saveMode').value = 'zip';
  doc.getElementById('convert').click();
  for (let t = 0; t < 600 && !saved.length; t++) await new Promise((r) => setTimeout(r, 50));
  check('one zip produced', saved.length === 1 && saved[0].type === 'application/zip', doc.getElementById('log').textContent.split('\n').slice(-2).join(' / '));
  if (!saved.length) { console.log(doc.getElementById('log').textContent); process.exit(1); }
  const zip = Buffer.from(await new Promise((res) => { const r = new w.FileReader(); r.onload = () => res(new Uint8Array(r.result)); r.readAsArrayBuffer(saved[0]); }));
  fs.writeFileSync(path.join(__dirname, '.out_zip.zip'), zip);
  // read the store-only zip's central directory
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])), n = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16); const names = [];
  for (let i = 0; i < n; i++) {
    const nl = zip.readUInt16LE(p + 28), off = zip.readUInt32LE(p + 42), size = zip.readUInt32LE(p + 20), name = zip.toString('latin1', p + 46, p + 46 + nl);
    const data = zip.subarray(off + 30 + zip.readUInt16LE(off + 26), off + 30 + zip.readUInt16LE(off + 26) + size);
    names.push(name);
    const ref = path.join(__dirname, '.out_js', name);
    check('zip entry ' + name + ' equals the core conversion', fs.existsSync(ref) && Buffer.compare(data, fs.readFileSync(ref)) === 0, size + ' bytes');
    p += 46 + nl;
  }
  check('five files in the zip (one dataset unticked)', n === 5, names.join(', '));
  console.log('page test: ' + fails + ' failure(s)');
  process.exit(fails ? 1 : 0);
})();
