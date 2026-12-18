
/* ===================================================================
   H5W — minimal HDF5 writer, DOM-free.
   Writes the "HDF5 1.6-style" layout: superblock v0, symbol-table groups
   (v1 B-tree + symbol node + local heap), version-1 object headers,
   contiguous storage, little-endian float64/float32 and fixed-length
   ASCII strings, scalar or N-d. Readable by libhdf5 (h5py, h5wasm) and
   by the structural parser of the dataviewer family.
   Tree: {type:'group', children:{name: node}, attrs:{}}
         {type:'dataset', dtype:'f64'|'f32'|'str', shape:[...], data, attrs:{}}
   attrs values: string -> fixed-length string, number -> float64 scalar.
   =================================================================== */
const H5W = (function () {
'use strict';
const UNDEF = 0xffffffffffffffffn;
const pad8 = n => (n + 7) & ~7;
const enc = s => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[i] = c < 128 ? c : 63; } return b; };

function dtypeBytes(dtype, strLen) {
  // datatype message body (version 1)
  if (dtype === 'str') {
    const b = new Uint8Array(8);
    b[0] = 0x13;            // version 1, class 3 (string)
    b[1] = 0x00;            // null-terminated, ASCII
    new DataView(b.buffer).setUint32(4, strLen, true);
    return b;
  }
  const f64 = dtype === 'f64';
  const b = new Uint8Array(20), dv = new DataView(b.buffer);
  b[0] = 0x11;              // version 1, class 1 (floating point)
  b[1] = 0x20;              // little endian, implied mantissa normalisation
  b[2] = f64 ? 63 : 31;     // sign bit location
  b[3] = 0;
  dv.setUint32(4, f64 ? 8 : 4, true);
  dv.setUint16(8, 0, true);                 // bit offset
  dv.setUint16(10, f64 ? 64 : 32, true);    // precision
  b[12] = f64 ? 52 : 23;                    // exponent location
  b[13] = f64 ? 11 : 8;                     // exponent size
  b[14] = 0;                                // mantissa location
  b[15] = f64 ? 52 : 23;                    // mantissa size
  dv.setUint32(16, f64 ? 1023 : 127, true); // exponent bias
  return b;
}
function dataspaceBytes(shape) {   // version 1; rank 0 = scalar
  const b = new Uint8Array(8 + 8 * shape.length), dv = new DataView(b.buffer);
  b[0] = 1; b[1] = shape.length; b[2] = 0;
  shape.forEach((d, i) => dv.setBigUint64(8 + 8 * i, BigInt(d), true));
  return b;
}
function attrMessage(name, value) {
  const nm = enc(name), nlen = nm.length + 1;
  let dt, data;
  if (typeof value === 'number') {
    dt = dtypeBytes('f64'); data = new Uint8Array(8); new DataView(data.buffer).setFloat64(0, value, true);
  } else {
    const s = enc(String(value)); dt = dtypeBytes('str', s.length + 1);
    data = new Uint8Array(s.length + 1); data.set(s);
  }
  const ds = dataspaceBytes([]);
  const size = 8 + pad8(nlen) + pad8(dt.length) + pad8(ds.length) + data.length;
  const b = new Uint8Array(pad8(size)), dv = new DataView(b.buffer);
  b[0] = 1; b[1] = 0;
  dv.setUint16(2, nlen, true); dv.setUint16(4, dt.length, true); dv.setUint16(6, ds.length, true);
  let p = 8; b.set(nm, p); p += pad8(nlen);
  b.set(dt, p); p += pad8(dt.length);
  b.set(ds, p); p += pad8(ds.length);
  b.set(data, p);
  return b;
}
// object header v1 from a list of {type, body}
function objectHeader(msgs) {
  let size = 0; for (const m of msgs) size += 8 + pad8(m.body.length);
  const b = new Uint8Array(16 + size), dv = new DataView(b.buffer);
  b[0] = 1; b[1] = 0; dv.setUint16(2, msgs.length, true);
  dv.setUint32(4, 1, true); dv.setUint32(8, size, true);
  let p = 16;
  for (const m of msgs) {
    dv.setUint16(p, m.type, true); dv.setUint16(p + 2, pad8(m.body.length), true);
    b[p + 4] = m.flags || 0;
    b.set(m.body, p + 8); p += 8 + pad8(m.body.length);
  }
  return b;
}

function datasetPayload(node) {
  if (node.dtype === 'str') {
    const s = enc(String(node.data)); const out = new Uint8Array(s.length + 1); out.set(s);
    return { bytes: out, strLen: s.length + 1, shape: [] };
  }
  const n = node.shape.reduce((a, b) => a * b, 1);
  const Arr = node.dtype === 'f64' ? Float64Array : Float32Array;
  const arr = new Arr(n);
  for (let i = 0; i < n; i++) arr[i] = node.data[i];
  // typed arrays are little-endian on every platform we target; enforce explicitly
  const bytes = new Uint8Array(arr.length * arr.BYTES_PER_ELEMENT), dv = new DataView(bytes.buffer);
  for (let i = 0; i < n; i++) { if (node.dtype === 'f64') dv.setFloat64(8 * i, arr[i], true); else dv.setFloat32(4 * i, arr[i], true); }
  return { bytes, strLen: 0, shape: node.shape.slice() };
}

function write(root) {
  // ---- pass 1: count children to fix the global symbol-node size (leaf K)
  let maxKids = 1;
  (function walk(g) {
    const k = Object.keys(g.children || {}); maxKids = Math.max(maxKids, k.length);
    for (const c of k) if (g.children[c].type === 'group') walk(g.children[c]);
  })(root);
  const leafK = Math.max(4, Math.ceil(maxKids / 2)), internalK = 16;
  const snodSize = 8 + 2 * leafK * 40;
  const btreeSize = 24 + (2 * internalK + 1) * 8 + 2 * internalK * 8;

  const chunks = []; let cursor = 96;   // superblock occupies [0,96)
  const alloc = (n) => { const a = cursor; cursor += pad8(n); return a; };

  // ---- pass 2: lay out every object (addresses), build bytes lazily
  function layoutGroup(g) {
    const names = Object.keys(g.children || {}).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); // strcmp order (ASCII)
    // local heap data: "" at 0, then names
    const offs = []; let hsz = 8;
    for (const nm of names) { offs.push(hsz); hsz += pad8(nm.length + 1); }
    const ohdrMsgs = [{ type: 0x11, body: new Uint8Array(16) }];
    for (const [an, av] of Object.entries(g.attrs || {})) ohdrMsgs.push({ type: 0x0c, body: attrMessage(an, av) });
    const ohdrBytes = objectHeader(ohdrMsgs);
    const G = { names, offs, hsz };
    G.ohdr = alloc(ohdrBytes.length); G.ohdrBytes = ohdrBytes;
    G.heap = alloc(32); G.heapData = alloc(hsz);
    G.btree = alloc(btreeSize); G.snod = alloc(snodSize);
    G.kids = names.map(nm => {
      const c = g.children[nm];
      return c.type === 'group' ? { group: layoutGroup(c) } : { ds: layoutDataset(c) };
    });
    // patch the symbol-table message with B-tree and heap addresses
    const dv = new DataView(ohdrBytes.buffer);
    dv.setBigUint64(16 + 8, BigInt(G.btree), true); dv.setBigUint64(16 + 16, BigInt(G.heap), true);
    return G;
  }
  function layoutDataset(node) {
    const pl = datasetPayload(node);
    const D = { pl };
    const msgs = [
      { type: 0x01, body: dataspaceBytes(pl.shape) },
      { type: 0x03, body: dtypeBytes(node.dtype, pl.strLen), flags: 1 },
      { type: 0x05, body: Uint8Array.of(2, 1, 2, 0) },         // fill value v2: early alloc, write if set, undefined
      { type: 0x08, body: new Uint8Array(18) },                 // layout v3, contiguous (patched below)
    ];
    for (const [an, av] of Object.entries(node.attrs || {})) msgs.push({ type: 0x0c, body: attrMessage(an, av) });
    D.ohdrBytes = objectHeader(msgs);
    D.ohdr = alloc(D.ohdrBytes.length);
    D.data = alloc(pl.bytes.length);
    // patch layout message (4th message): find its offset
    let p = 16;
    for (let i = 0; i < 3; i++) p += 8 + pad8(msgs[i].body.length);
    const b = D.ohdrBytes, dv = new DataView(b.buffer);
    b[p + 8] = 3; b[p + 9] = 1;
    dv.setBigUint64(p + 10, BigInt(D.data), true);
    dv.setBigUint64(p + 18, BigInt(pl.bytes.length), true);
    return D;
  }
  const R = layoutGroup(root);
  const eof = cursor;
  const buf = new Uint8Array(eof), dv = new DataView(buf.buffer);

  // ---- superblock v0
  buf.set([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf[8] = 0; buf[9] = 0; buf[10] = 0; buf[11] = 0; buf[12] = 0; buf[13] = 8; buf[14] = 8; buf[15] = 0;
  dv.setUint16(16, leafK, true); dv.setUint16(18, internalK, true);
  dv.setUint32(20, 0, true);
  dv.setBigUint64(24, 0n, true);           // base address
  dv.setBigUint64(32, UNDEF, true);        // free-space info
  dv.setBigUint64(40, BigInt(eof), true);  // end of file
  dv.setBigUint64(48, UNDEF, true);        // driver info
  // root symbol-table entry (40 bytes at 56)
  dv.setBigUint64(56, 0n, true); dv.setBigUint64(64, BigInt(R.ohdr), true);
  dv.setUint32(72, 1, true); dv.setUint32(76, 0, true);
  dv.setBigUint64(80, BigInt(R.btree), true); dv.setBigUint64(88, BigInt(R.heap), true);

  (function emitGroup(G) {
    buf.set(G.ohdrBytes, G.ohdr);
    // local heap
    buf.set(enc('HEAP'), G.heap); buf[G.heap + 4] = 0;
    dv.setBigUint64(G.heap + 8, BigInt(G.hsz), true);
    dv.setBigUint64(G.heap + 16, 1n, true);              // no free block (H5HL_FREE_NULL)
    dv.setBigUint64(G.heap + 24, BigInt(G.heapData), true);
    G.names.forEach((nm, i) => buf.set(enc(nm), G.heapData + G.offs[i]));
    // B-tree (one leaf pointing at one symbol node)
    const t = G.btree;
    buf.set(enc('TREE'), t); buf[t + 4] = 0; buf[t + 5] = 0;
    dv.setUint16(t + 6, G.names.length ? 1 : 0, true);
    dv.setBigUint64(t + 8, UNDEF, true); dv.setBigUint64(t + 16, UNDEF, true);
    if (G.names.length) {
      dv.setBigUint64(t + 24, 0n, true);
      dv.setBigUint64(t + 32, BigInt(G.snod), true);
      dv.setBigUint64(t + 40, BigInt(G.offs[G.offs.length - 1]), true);
    }
    // symbol node
    const s = G.snod;
    buf.set(enc('SNOD'), s); buf[s + 4] = 1; buf[s + 5] = 0;
    dv.setUint16(s + 6, G.names.length, true);
    G.kids.forEach((k, i) => {
      const e = s + 8 + 40 * i;
      dv.setBigUint64(e, BigInt(G.offs[i]), true);
      if (k.group) {
        dv.setBigUint64(e + 8, BigInt(k.group.ohdr), true);
        dv.setUint32(e + 16, 1, true);
        dv.setBigUint64(e + 24, BigInt(k.group.btree), true); dv.setBigUint64(e + 32, BigInt(k.group.heap), true);
        emitGroup(k.group);
      } else {
        dv.setBigUint64(e + 8, BigInt(k.ds.ohdr), true);
        dv.setUint32(e + 16, 0, true);
        buf.set(k.ds.ohdrBytes, k.ds.ohdr);
        buf.set(k.ds.pl.bytes, k.ds.data);
      }
    });
  })(R);
  return buf;
}
return { write };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = H5W;
