/* Write an HDF5 file with simarpes' own writer (vendor/h5w.js, unmodified).
   Input: a JSON spec of the H5W tree, in which each numeric dataset names a raw
   little-endian binary file instead of carrying its values:
     {type:'dataset', dtype:'f32'|'f64', shape:[...], bin:'/path/x.bin', binType:'f32'|'f64', attrs:{}}
   String datasets and attributes are given inline, as H5W expects.
   Usage: node h5w_write.js spec.json out.h5 */
'use strict';
const fs = require('fs'), path = require('path');
const H5W = require(path.join(__dirname, '..', 'vendor', 'h5w.js'));

function load(node) {
  if (node.type === 'group') {
    for (const k of Object.keys(node.children || {})) node.children[k] = load(node.children[k]);
    return node;
  }
  if (node.bin) {
    const b = fs.readFileSync(node.bin);
    const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
    node.data = node.binType === 'f64' ? new Float64Array(ab) : new Float32Array(ab);
    const n = node.shape.reduce((a, c) => a * c, 1);
    if (node.data.length !== n) throw new Error('size mismatch for ' + node.bin + ': ' + node.data.length + ' vs ' + n);
    delete node.bin; delete node.binType;
  }
  return node;
}

const [spec, out] = process.argv.slice(2);
const tree = load(JSON.parse(fs.readFileSync(spec, 'utf8')));
const bytes = H5W.write(tree);
fs.writeFileSync(out, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
