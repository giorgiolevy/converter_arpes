/* converter_arpes core: read ARPES files and prepare them for simarpes' HDF5 writer (H5W).
   No page code: index.html and the Node tests load this same text. It mirrors python/*.py rule
   for rule (axis order, ascending axes, labels, provenance) so both give the same files.
   Formats: NeXus NXmpes (via h5wasm, injected), Scienta Igor .ibw/.pxt, SPECS .sp2/.xy. */
var ConvCore = (function () {
  'use strict';
  var VERSION = '1.0.0';

  /* ---------- Python-compatible text helpers (the provenance must read as python/ writes it) */
  function pyFloat(x) {
    if (x === null || x === undefined) return 'None';
    if (Number.isNaN(x)) return 'nan';
    if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
    if (x === 0) return (Object.is(x, -0) ? '-' : '') + '0.0';
    var e = x.toExponential(), m = e.split('e'), digits = m[0].replace('-', '').replace('.', ''), exp = parseInt(m[1], 10);
    var sign = x < 0 ? '-' : '';
    if (exp < -4 || exp >= 16) {
      var mant = digits.length > 1 ? digits[0] + '.' + digits.slice(1) : digits;
      return sign + mant + 'e' + (exp < 0 ? '-' : '+') + String(Math.abs(exp)).padStart(2, '0');
    }
    if (exp < 0) return sign + '0.' + '0'.repeat(-exp - 1) + digits;
    if (digits.length <= exp + 1) return sign + digits + '0'.repeat(exp + 1 - digits.length) + '.0';
    return sign + digits.slice(0, exp + 1) + '.' + digits.slice(exp + 1);
  }
  function pyStr(s) {
    if (s.indexOf("'") >= 0 && s.indexOf('"') < 0) return '"' + s.replace(/\\/g, '\\\\') + '"';
    return "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  }
  function pyRepr(v, isInt) {
    if (v === null || v === undefined) return 'None';
    if (Array.isArray(v)) return '[' + v.map(function (x) { return pyRepr(x, isInt); }).join(', ') + ']';
    if (typeof v === 'string') return pyStr(v);
    if (typeof v === 'number') return isInt ? String(v) : pyFloat(v);
    return String(v);
  }
  function ascii(s) { return String(s).replace(/[^\x00-\x7f]/g, '?'); }
  function jsonAscii(o) { return JSON.stringify(o).replace(/[\u007f-\uffff]/g, function (c) { return '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'); }); }
  function latin1(bytes) { var s = ''; for (var i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + 8192))); return s; }
  var FLOAT_RE = /^[+-]?(?:\d+(?:_\d+)*\.?(?:\d+(?:_\d+)*)?|\.\d+(?:_\d+)*)(?:[eE][+-]?\d+)?$/;
  function number(v) {   // Python float(v) when it succeeds, else v unchanged (None stays None)
    if (v === undefined || v === null) return null;
    if (typeof v === 'number') return v;
    var s = String(v).trim();
    if (FLOAT_RE.test(s)) return Number(s.replace(/_/g, ''));
    var l = s.toLowerCase();
    if (/^[+-]?(inf|infinity)$/.test(l)) return l[0] === '-' ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(l)) return NaN;
    return v;
  }
  function basename(p) { return String(p).split(/[\\/]/).pop(); }
  function stem(p) { var b = basename(p); var i = b.lastIndexOf('.'); return i > 0 ? b.slice(0, i) : b; }
  function ext(p) { var b = basename(p).toLowerCase(); var i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; }

  /* ---------- MD5 (provenance: original_md5) */
  function md5(bytes) {
    var K = new Uint32Array(64), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    for (var i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    var n = bytes.length, padLen = ((n + 8) >> 6 << 6) + 64, buf = new Uint8Array(padLen);
    buf.set(bytes); buf[n] = 0x80;
    var bits = n * 8, dv = new DataView(buf.buffer);
    dv.setUint32(padLen - 8, bits >>> 0, true); dv.setUint32(padLen - 4, Math.floor(bits / 4294967296), true);
    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476, M = new Uint32Array(16);
    for (var off = 0; off < padLen; off += 64) {
      for (var j = 0; j < 16; j++) M[j] = dv.getUint32(off + 4 * j, true);
      var A = a0, B = b0, C = c0, D = d0;
      for (var t = 0; t < 64; t++) {
        var F, g;
        if (t < 16) { F = (B & C) | (~B & D); g = t; }
        else if (t < 32) { F = (D & B) | (~D & C); g = (5 * t + 1) % 16; }
        else if (t < 48) { F = B ^ C ^ D; g = (3 * t + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * t) % 16; }
        F = (F + A + K[t] + M[g]) >>> 0;
        A = D; D = C; C = B;
        var s = S[(t >> 4) * 4 + (t % 4)];
        B = (B + ((F << s) | (F >>> (32 - s)))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    var out = '';
    [a0, b0, c0, d0].forEach(function (w) { for (var q = 0; q < 4; q++) out += ((w >>> (8 * q)) & 255).toString(16).padStart(2, '0'); });
    return out;
  }

  /* ---------- shared output rules (python/simarpes_h5.py) */
  function classify(name, unit) {
    var n = name.toLowerCase(), u = (unit || '').toLowerCase();
    if (n.indexOf('delay') >= 0 || u === 'fs' || u === 'ps') return 'delay';
    if (n.indexOf('energy') >= 0 || u === 'ev') return 'energy';
    if (u.indexOf('angst') >= 0 || u.indexOf('1/a') >= 0 || /(kx|ky)$/.test(n) || n.indexOf('k_par') >= 0) return 'momentum';
    if (n.indexOf('angle') >= 0 || u.indexOf('degree') >= 0 || u === 'deg') return 'angle';
    return 'other';
  }
  function axisInfo(a) {
    if (a.label) return a.label;
    var n = a.src.toLowerCase(), unit = a.unit_src;
    switch (a.kind) {
      case 'energy': return n.indexOf('kinetic') >= 0 ? ['E_kin', 'E_kin', 'eV'] : (n.indexOf('binding') >= 0 ? ['E_bin', 'E_bin', 'eV'] : ['E', 'E', 'eV']);
      case 'momentum': { var lab = /ky$/.test(n) ? 'ky' : (/kx$/.test(n) ? 'kx' : 'k_par'); return [lab, lab, '1/A']; }
      case 'angle': return ['angle', 'angle', 'deg'];
      case 'scan': return [a.src, a.src, unit || ''];
      case 'delay': return ['delay', 'pump-probe delay', 'fs'];
      default: return [a.src, a.src, unit || ''];
    }
  }
  /* data: {shape:[...], values: Float64Array, C order} */
  function transpose(data, order) {
    var sh = data.shape, nd = sh.length, nsh = order.map(function (o) { return sh[o]; });
    var st = new Array(nd); st[nd - 1] = 1; for (var d = nd - 2; d >= 0; d--) st[d] = st[d + 1] * sh[d + 1];
    var nst = order.map(function (o) { return st[o]; });
    var out = new Float64Array(data.values.length), v = data.values;
    if (nd === 2) { var p = 0; for (var i = 0; i < nsh[0]; i++) for (var j = 0; j < nsh[1]; j++) out[p++] = v[i * nst[0] + j * nst[1]]; }
    else { var q = 0; for (var i3 = 0; i3 < nsh[0]; i3++) for (var j3 = 0; j3 < nsh[1]; j3++) for (var k3 = 0; k3 < nsh[2]; k3++) out[q++] = v[i3 * nst[0] + j3 * nst[1] + k3 * nst[2]]; }
    return { shape: nsh, values: out };
  }
  function flip(data, axis) {
    var sh = data.shape, nd = sh.length, st = new Array(nd); st[nd - 1] = 1;
    for (var d = nd - 2; d >= 0; d--) st[d] = st[d + 1] * sh[d + 1];
    var out = new Float64Array(data.values.length), v = data.values, idx = new Array(nd).fill(0);
    for (var p = 0; p < v.length; p++) {
      var r = p, src = 0;
      for (var d2 = 0; d2 < nd; d2++) { idx[d2] = Math.floor(r / st[d2]); r -= idx[d2] * st[d2]; }
      for (var d3 = 0; d3 < nd; d3++) src += (d3 === axis ? sh[d3] - 1 - idx[d3] : idx[d3]) * st[d3];
      out[p] = v[src];
    }
    return { shape: sh.slice(), values: out };
  }
  function orderAxes(data, axes) {
    var notes = [], nd = data.shape.length;
    if (nd !== 2 && nd !== 3) throw new Error('only 2D and 3D data are supported, got shape ' + JSON.stringify(data.shape));
    if (axes.length !== nd || axes.some(function (a, i) { return a.values.length !== data.shape[i]; })) throw new Error('axes do not match the data shape');
    var kinds = axes.map(function (a) { return a.kind; });
    var ie = kinds.indexOf('energy'); if (ie < 0) throw new Error('no energy axis among ' + JSON.stringify(kinds));
    var order;
    if (nd === 2) order = [ie, 1 - ie];
    else if (kinds.indexOf('delay') >= 0) { var idl = kinds.indexOf('delay'); order = [idl, ie, [0, 1, 2].filter(function (i) { return i !== idl && i !== ie; })[0]]; }
    else {
      var rest = [0, 1, 2].filter(function (i) { return i !== ie; });
      var ky = rest.filter(function (i) { return /ky$/.test(axes[i].src.toLowerCase()); }), kx = rest.filter(function (i) { return /kx$/.test(axes[i].src.toLowerCase()); });
      var det = rest.filter(function (i) { return axes[i].detector; });
      if (ky.length && kx.length) order = [ie, ky[0], kx[0]];
      else if (det.length === 1) order = [ie, rest.filter(function (i) { return i !== det[0]; })[0], det[0]];
      else order = [ie].concat(rest);
    }
    var ident = order.every(function (o, i) { return o === i; });
    if (!ident) notes.push('transposed source dimensions ' + pyRepr(order.map(function (_, i) { return i; }), true) + ' -> output order ' + pyRepr(order, true) +
      ' (source axes ' + pyRepr(order.map(function (i) { return axes[i].src; })) + ')');
    if (!ident) data = transpose(data, order);
    axes = order.map(function (i) { return Object.assign({}, axes[i]); });
    for (var d = 0; d < axes.length; d++) {
      var v = Float64Array.from(axes[d].values);
      if (v.length > 1 && v[0] > v[v.length - 1]) {
        data = flip(data, d); v = v.slice().reverse();
        notes.push('axis ' + d + ' (' + axes[d].src + ') was descending; reversed it and the data along it');
      }
      for (var k = 1; k < v.length; k++) if (!(v[k] - v[k - 1] > 0)) { notes.push('WARNING: axis ' + d + ' (' + axes[d].src + ') is not monotonic'); break; }
      axes[d].values = v;
    }
    return { data: data, axes: axes, notes: notes };
  }
  function isIntegerValued(v) { for (var i = 0; i < v.length; i++) if (!Number.isFinite(v[i]) || v[i] !== Math.round(v[i])) return false; return true; }

  /* build the H5W tree (same as python/simarpes_h5.write) */
  function tree(prep) {
    var data = prep.data, axes = prep.axes, title = prep.title, srcJson = jsonAscii(prep.source);
    var f32 = function (a) { return Float32Array.from(a); };
    if (data.shape.length === 2) {
      var yi = axisInfo(axes[0]), xi = axisInfo(axes[1]);
      return { type: 'group', attrs: { source: srcJson }, children: {
        Data2d: { type: 'dataset', dtype: 'f64', shape: data.shape, data: data.values, attrs: { name: ascii(title.slice(0, 200) || 'converted'), metadata: ascii(prep.summary), label: prep.label } },
        XAXIS: { type: 'dataset', dtype: 'f32', shape: [axes[1].values.length], data: f32(axes[1].values), attrs: { xlabel: ascii(xi[0]), xunit: ascii(xi[2]), xname: ascii(xi[1]) } },
        YAXIS: { type: 'dataset', dtype: 'f32', shape: [axes[0].values.length], data: f32(axes[0].values), attrs: { ylabel: ascii(yi[0]), yunit: ascii(yi[2]), yname: ascii(yi[1]) } } } };
    }
    var str = function (v) { return { type: 'dataset', dtype: 'str', data: ascii(v) }; };
    var kids = { DATA: { type: 'dataset', dtype: 'f32', shape: data.shape, data: Float32Array.from(data.values) } };
    'ZYX'.split('').forEach(function (key, i) {
      var info = axisInfo(axes[i]);
      kids[key + 'AXIS'] = { type: 'dataset', dtype: 'f32', shape: [axes[i].values.length], data: f32(axes[i].values) };
      kids[key + 'NAME'] = str(info[1]); kids[key + 'LABEL'] = str(info[0]); kids[key + 'UNIT'] = str(info[2]);
    });
    kids.NAME = str(title.slice(0, 200) || 'converted'); kids.LABEL = str(prep.label); kids.METADATA = str(prep.summary); kids.SOURCE = str(srcJson);
    return { type: 'group', children: kids };
  }
  function summaryOf(title, file, doi, license) {
    return (title + ' | ' + basename(file) + ' | ' + (doi ? 'doi:' + doi : 'no DOI')).slice(0, 238);
  }

  /* ---------- Igor binary wave (version 5; the format SES writes) */
  var IGOR_TYPES = { 2: [4, 'getFloat32'], 4: [8, 'getFloat64'], 8: [1, 'getInt8'], 0x48: [1, 'getUint8'], 0x10: [2, 'getInt16'], 0x50: [2, 'getUint16'], 0x20: [4, 'getInt32'], 0x60: [4, 'getUint32'] };
  function readIbw(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var le = true, ver = dv.getInt16(0, true);
    if (ver !== 5 && dv.getInt16(0, false) === 5) { le = false; ver = 5; }
    if (ver !== 5) throw new Error('Igor binary wave version ' + dv.getInt16(0, true) + ' not supported (version 5 is)');
    var i32 = function (o) { return dv.getInt32(o, le); };
    var wfmSize = i32(4), formulaSize = i32(8), noteSize = i32(12), dataEUnitsSize = i32(16);
    var dimEUnitsSize = [0, 1, 2, 3].map(function (k) { return i32(20 + 4 * k); }), dimLabelsSize = [0, 1, 2, 3].map(function (k) { return i32(36 + 4 * k); });
    var H = 64, npnts = i32(H + 12), type = dv.getInt16(H + 16, le);
    var nameBytes = bytes.subarray(H + 28, H + 60), z = nameBytes.indexOf(0), bname = latin1(z >= 0 ? nameBytes.subarray(0, z) : nameBytes);
    var nDim = [0, 1, 2, 3].map(function (k) { return i32(H + 68 + 4 * k); }).filter(function (n) { return n > 0; });
    var sfA = [0, 1, 2, 3].map(function (k) { return dv.getFloat64(H + 84 + 8 * k, le); }), sfB = [0, 1, 2, 3].map(function (k) { return dv.getFloat64(H + 116 + 8 * k, le); });
    var dimUnits = [0, 1, 2, 3].map(function (k) { var b = bytes.subarray(H + 152 + 4 * k, H + 156 + 4 * k), zz = b.indexOf(0); return latin1(zz >= 0 ? b.subarray(0, zz) : b); });
    var t = IGOR_TYPES[type];
    if (!t) throw new Error('Igor wave type ' + type + ' not supported (complex or text)');
    if (!nDim.length) nDim = [npnts];
    var off = H + 320, data = new Float64Array(npnts);
    for (var i = 0; i < npnts; i++) data[i] = dv[t[1]](off + i * t[0], le);
    var p = H + wfmSize;
    p += formulaSize;
    var note = bytes.subarray(p, p + noteSize); p += noteSize;
    p += dataEUnitsSize;
    var dimE = '';
    dimEUnitsSize.forEach(function (n) { dimE += latin1(bytes.subarray(p, p + n)); p += n; });
    if (!dimE) dimE = dimUnits.slice(0, nDim.length).join('');
    // Igor stores column-major: index (i, j, k) at i + n0 * (j + n1 * k); return C order [n0][n1][n2]
    var nd = nDim.length, C = new Float64Array(npnts);
    if (nd === 1) C.set(data);
    else if (nd === 2) { var n0 = nDim[0], n1 = nDim[1], q = 0; for (var a = 0; a < n0; a++) for (var b2 = 0; b2 < n1; b2++) C[q++] = data[a + n0 * b2]; }
    else if (nd === 3) { var m0 = nDim[0], m1 = nDim[1], m2 = nDim[2], r = 0; for (var a3 = 0; a3 < m0; a3++) for (var b3 = 0; b3 < m1; b3++) for (var c3 = 0; c3 < m2; c3++) C[r++] = data[a3 + m0 * (b3 + m1 * c3)]; }
    else throw new Error('waves of ' + nd + ' dimensions are not converted');
    return { name: bname, shape: nDim, values: C, sfA: sfA, sfB: sfB, dimension_units: dimE, note: note };
  }
  function readPacked(bytes) {   // .pxt / .pxp: records of 8-byte headers; wave records hold an .ibw image
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), le = true, waves = [], p = 0;
    var t0 = dv.getUint16(0, true) & 0x7fff; if (t0 > 20) le = false;
    while (p + 8 <= bytes.length) {
      var rtype = dv.getUint16(p, le) & 0x7fff, n = dv.getUint32(p + 4, le);
      if (rtype === 3) waves.push(readIbw(bytes.subarray(p + 8, p + 8 + n)));
      p += 8 + n;
    }
    return waves;
  }
  function parseNote(raw) {
    var text = typeof raw === 'string' ? raw : latin1(raw);
    var sec = '', out = { '': {} };
    text.split(/[\r\n]+/).forEach(function (line) {
      line = line.trim(); if (!line) return;
      var m = /^\[(.+)\]$/.exec(line);
      if (m) { sec = m[1].trim(); if (!(sec in out)) out[sec] = {}; return; }
      var i = line.indexOf('=');
      if (i >= 0) { if (!(sec in out)) out[sec] = {}; out[sec][line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
      else if (line.toUpperCase() === line && line.toLowerCase() !== line && line.length < 40) { sec = line; if (!(sec in out)) out[sec] = {}; }
    });
    return out;
  }
  var SES_KEYS = { 'DetectorMode': 'detector_mode', 'Detector Mode': 'detector_mode', 'Number of Sweeps': 'n_sweeps', 'Step Time': 'step_time_ms',
    'Acquisition Mode': 'acquisition_mode', 'Pass Energy': 'pass_energy_eV', 'Lens Mode': 'lens_mode', 'Excitation Energy': 'photon_energy_eV',
    'Energy Scale': 'energy_scale', 'Energy Step': 'energy_step_eV', 'Detector First X-Channel': 'detector_first_x', 'Detector Last X-Channel': 'detector_last_x',
    'Detector First Y-Channel': 'detector_first_y', 'Detector Last Y-Channel': 'detector_last_y', 'Number of Slices': 'n_slices', 'Instrument': 'instrument',
    'Region Name': 'region_name', 'Date': 'date', 'Time': 'time' };
  function scientaWave(w, file, md5hex, doi, license) {
    var nd = w.shape.length;
    if (nd !== 2 && nd !== 3) return null;
    var note = parseNote(w.note), flat = {};
    Object.keys(note).forEach(function (s) { Object.keys(note[s]).forEach(function (k) { flat[k] = note[s][k]; }); });
    var labels = [], re = /([^\[\]]+?)\s*\[([^\]]*)\]/g, m;
    while ((m = re.exec(w.dimension_units))) labels.push([m[1].trim(), m[2].trim()]);
    var notes = [];
    if (labels.length < nd) {
      var scale = flat['Energy Scale'] !== undefined ? flat['Energy Scale'] : 'Kinetic';
      labels = [[scale + ' Energy', 'eV'], ['Y-Scale', 'deg'], ['Scan', 'deg']].slice(0, nd);
      notes.push('the file names no axes; assumed dimension 0 = ' + scale + ' energy (from the note), 1 = detector angle, 2 = scanned axis');
    }
    var axes = [];
    for (var d = 0; d < nd; d++) {
      var nm = labels[d][0], unit = labels[d][1], vals = new Float64Array(w.shape[d]);
      for (var i = 0; i < w.shape[d]; i++) vals[i] = w.sfB[d] + w.sfA[d] * i;
      var kind = (d === 0 || nm.toLowerCase().indexOf('energy') >= 0) ? 'energy' : (d === 1 ? 'angle' : 'scan');
      var ax = { src: nm, unit_src: unit, kind: kind, values: vals }; if (kind === 'angle') ax.detector = true;
      axes.push(ax);
    }
    var o = orderAxes({ shape: w.shape.slice(), values: w.values }, axes);
    notes = notes.concat(o.notes);
    var integer = isIntegerValued(o.data.values), meta = {};
    Object.keys(flat).forEach(function (k) { if (k in SES_KEYS) meta[SES_KEYS[k]] = number(flat[k]); });
    var title = flat['Region Name'] || flat['Spectrum Name'] || w.name;
    var source = { converter: 'scienta_igor.py ' + VERSION, source_format: 'scienta-igor', dataset_doi: doi, license: license,
      original_file: basename(file), original_md5: md5hex, wave: w.name, title: title,
      source_axes: o.axes.map(function (a) { return a.src; }), source_axis_units: o.axes.map(function (a) { return a.unit_src; }),
      integer_valued: integer, transformations: notes, certification_metadata: meta, note: note };
    return { id: w.name, data: o.data, axes: o.axes, title: title, summary: summaryOf(title, file, doi, license), source: source, label: integer ? 'counts' : 'intensity' };
  }

  /* ---------- SPECS */
  function lines(bytes) { return latin1(bytes).split('\n'); }
  function readSp2(bytes) {
    var head = { '': {} }, sec = '', dims = null, vals = [];
    lines(bytes).forEach(function (line) {
      var s = line.trim(); if (!s) return;
      if (s[0] === '#') {
        var body = s.slice(1).trim(), m = /^\[(.+)\]$/.exec(body);
        if (m) { sec = m[1].trim(); if (!(sec in head)) head[sec] = {}; }
        else if (body.indexOf('=') >= 0) {
          var i = body.indexOf('='), k = body.slice(0, i).trim(), v = body.slice(i + 1).split(' # ')[0].trim().replace(/^"+|"+$/g, '');
          if (!(sec in head)) head[sec] = {}; head[sec][k] = v;
        }
        return;
      }
      if (s === 'P2') return;
      if (dims === null) { dims = s.split(/\s+/).map(function (x) { return parseInt(x, 10); }); return; }
      vals.push(Number(s));
    });
    if (!dims) throw new Error('no dimension line');
    var nx = dims[0], ny = dims[1];
    if (vals.length !== nx * ny) throw new Error('expected ' + nx * ny + ' values, found ' + vals.length);
    return { head: head, dims: dims, data: { shape: [ny, nx], values: Float64Array.from(vals) } };
  }
  function centres(lo, hi, n) { var step = (hi - lo) / n, out = new Float64Array(n); for (var i = 0; i < n; i++) out[i] = lo + step * (i + 0.5); return out; }
  function specsSp2(bytes, file, md5hex, doi, license) {
    var r = readSp2(bytes), flat = {};
    Object.keys(r.head).forEach(function (s) { Object.keys(r.head[s]).forEach(function (k) { flat[k] = r.head[s][k]; }); });
    var rng = function (key) { return (flat[key].match(/-?[0-9]+\.?[0-9]*(?:[eE][-+]?[0-9]+)?/g) || []).slice(0, 2).map(Number); };
    var ex = rng('X Range'), ay = rng('Y Range'), ny = r.data.shape[0], nx = r.data.shape[1];
    var axes = [{ src: flat['Y Label'] || 'angle', unit_src: 'deg', kind: 'angle', detector: true, values: centres(ay[0], ay[1], ny) },
                { src: flat['X Label'] || 'Kinetic Energy', unit_src: 'eV', kind: 'energy', values: centres(ex[0], ex[1], nx) }];
    var notes = ['X Range ' + pyRepr(ex) + ' and Y Range ' + pyRepr(ay) + ' taken as outer edges of the ' + nx + ' x ' + ny + ' channel grid; axes are channel centres (assumption)',
                 'third number of the dimension line (' + (r.dims.length > 2 ? pyRepr(r.dims.slice(2), true) : 'none') + ') not interpreted'];
    var o = orderAxes(r.data, axes); notes = notes.concat(o.notes);
    var integer = isIntegerValued(o.data.values), g = function (k) { return flat[k] === undefined ? null : flat[k]; };
    var meta = { detector_mode: g('BgMode'), lens_mode: g('lensmode') || g('Lens Mode'), pass_energy_eV: number(g('Ep')), kinetic_energy_eV: number(g('Ek')),
      integration_time_s: number(g('integration_time')), total_integration_time_s: number(g('total_integration_time')), n_accumulated_images: number(g('numOfAccImages')),
      count_rate_cps: number(g('Count Rate [cps]')), detector_voltage_V: number(g('DetectorVoltage [V]')), screen_voltage_V: number(g('ScreenVoltage [V]')),
      analyzer: g('Analyzer Model'), camera: g('Detector'), camera_size_px: [number(g('SIZE_X')), number(g('SIZE_Y'))], entrance_slit: g('entranceSlit'),
      work_function_eV: number(g('WF')), value_unit: integer ? 'counts' : 'unknown' };
    if (!integer && String(g('BgMode') || '').indexOf('Single Event') >= 0) {
      meta.value_unit = 'counts, resampled onto the energy-angle grid (fractional; sums keep the counts)';
      notes.push('single-event counts redistributed by Prodigy\'s image correction onto ' + nx + ' x ' + ny + ' channels from a ' + g('SIZE_X') + ' x ' + g('SIZE_Y') +
                 ' camera: values are fractional, so statistics need sums over regions');
    }
    var title = stem(file);
    var source = { converter: 'specs_prodigy.py ' + VERSION, source_format: 'specs-sp2', dataset_doi: doi, license: license, original_file: basename(file), original_md5: md5hex,
      title: title, source_axes: o.axes.map(function (a) { return a.src; }), source_axis_units: o.axes.map(function (a) { return a.unit_src; }),
      integer_valued: integer, transformations: notes, certification_metadata: meta, header: r.head };
    return [{ id: title, data: o.data, axes: o.axes, title: title, summary: summaryOf(title, file, doi, license), source: source, label: integer ? 'counts' : 'intensity' }];
  }
  function readXy(bytes) {
    var regions = [], region = null, cycle = null, curve = null, exp = {};
    var close = function () { if (curve && cycle) cycle.curves.push(curve); curve = null; };
    lines(bytes).forEach(function (line) {
      var s = line.replace(/\r$/, '').trim(); if (!s) return;
      if (s[0] === '#') {
        var body = s.slice(1).trim(), m;
        if (body.indexOf('Region:') === 0) { close(); region = { head: { Region: body.split(':').slice(1).join(':').trim() }, cycles: [] }; regions.push(region); cycle = null; return; }
        if (/^Cycle:\s*(\d+)\s*,\s*Curve:\s*(\d+)/.test(body)) { close(); curve = [null, [], []]; return; }
        if (/^Cycle:\s*(\d+)\s*$/.test(body)) { close(); cycle = { param: null, scans: null, curves: [] }; region.cycles.push(cycle); return; }
        m = /^Parameter:\s*"(.+?)\s*(?:\[(.*?)\])?"\s*=\s*(\S+)/.exec(body);
        if (m && cycle) { cycle.param = [m[1], m[2] || '', Number(m[3])]; return; }
        if (body.indexOf('Number of Scans:') === 0 && cycle) { cycle.scans = number(body.split(':').slice(1).join(':').trim()); return; }
        if (body.indexOf('NonEnergyOrdinate:') === 0 && curve) { curve[0] = Number(body.split(':').slice(1).join(':')); return; }
        var i = body.indexOf(':');
        if (i >= 0) { var k = body.slice(0, i).trim(), v = body.slice(i + 1).trim(); if (!region) exp[k] = v; else if (!cycle) region.head[k] = v; }
        return;
      }
      if (curve) { var t = s.split(/\s+/); curve[1].push(Number(t[0])); curve[2].push(Number(t[1])); }
    });
    close();
    return { exp: exp, regions: regions };
  }
  function specsXy(bytes, file, md5hex, doi, license) {
    var r = readXy(bytes), out = [];
    r.regions.forEach(function (reg, ir) {
      var cycles = reg.cycles.filter(function (c) { return c.curves.length; }), e0 = cycles[0].curves[0][1];
      var emax = Math.max.apply(null, e0.map(Math.abs)), tol = 1e-6 * Math.max(1, emax);
      cycles.forEach(function (c) { c.curves.forEach(function (cv) {
        if (cv[1].length !== e0.length || cv[1].some(function (e, i) { return Math.abs(e - e0[i]) > tol; })) throw new Error('region ' + reg.head.Region + ': curves have different energy grids'); }); });
      var nc = cycles.length, nk = cycles[0].curves.length, ne = e0.length, vals = new Float64Array(nc * nk * ne), q = 0;
      cycles.forEach(function (c) { c.curves.forEach(function (cv) { for (var i = 0; i < ne; i++) vals[q++] = cv[2][i]; }); });
      var h = reg.head, lens = h['Analyzer Lens'] !== undefined ? h['Analyzer Lens'] : '';
      var notes = ['non-energy ordinate unit not stated in the file; taken as deg (angle-resolving lens \'' + lens + '\') (assumption)'];
      var axE = { src: (r.exp['Energy Axis'] !== undefined ? r.exp['Energy Axis'] : 'Kinetic').indexOf('Kinetic') >= 0 ? 'Kinetic Energy' : 'Binding Energy', unit_src: 'eV', kind: 'energy', values: Float64Array.from(e0) };
      var axA = { src: 'NonEnergyOrdinate', unit_src: 'deg', kind: 'angle', detector: true, values: Float64Array.from(cycles[0].curves.map(function (cv) { return cv[0]; })) };
      var data, axes;
      if (nc === 1) { data = { shape: [nk, ne], values: vals }; axes = [axA, axE]; }
      else {
        var p = cycles.map(function (c) { return c.param; });
        if (p.some(function (x) { return x === null; })) throw new Error('region ' + h.Region + ': several cycles but no scan parameter');
        var unit = p[0][1].replace(/\u00b0/g, 'deg');
        data = { shape: [nc, nk, ne], values: vals }; axes = [{ src: p[0][0], unit_src: unit, kind: 'scan', values: Float64Array.from(p.map(function (x) { return x[2]; })) }, axA, axE];
      }
      var o = orderAxes(data, axes); notes = notes.concat(o.notes);
      var integer = isIntegerValued(o.data.values), rate = r.exp['Count Rate'] || '', g = function (k) { return h[k] === undefined ? null : h[k]; };
      var meta = { value_unit: rate.indexOf('per Second') >= 0 ? 'counts/s' : (rate || 'unknown'), dwell_time_s: number(g('Dwell Time')),
        n_scans: nc > 1 ? cycles.map(function (c) { return c.scans; }) : cycles[0].scans, scan_mode: g('Scan Mode'), lens_mode: lens, slit: g('Analyzer Slit'),
        pass_energy_eV: number(g('Pass Energy')), photon_energy_eV: number(g('Excitation Energy')), detector_voltage_V: number(g('Detector Voltage')),
        work_function_eV: number(g('Eff. Workfunction')), acquisition_date: g('Acquisition Date'), separate_scan_data: r.exp['Separate Scan Data'] === undefined ? null : r.exp['Separate Scan Data'] };
      if (meta.value_unit === 'counts/s') notes.push('values are counts per second as exported; counts = value x dwell time x number of scans if Prodigy averaged the scans (to be confirmed by the user)');
      var title = h.Region || stem(file);
      var source = { converter: 'specs_prodigy.py ' + VERSION, source_format: 'specs-xy', dataset_doi: doi, license: license, original_file: basename(file), original_md5: md5hex,
        title: title, source_axes: o.axes.map(function (a) { return a.src; }), source_axis_units: o.axes.map(function (a) { return a.unit_src; }),
        integer_valued: integer, transformations: notes, certification_metadata: meta, export_settings: r.exp, region_header: h };
      out.push({ id: r.regions.length === 1 ? title : String(ir + 1), suffix: r.regions.length === 1 ? '' : '_' + (ir + 1), data: o.data, axes: o.axes, title: title,
        summary: summaryOf(title, file, doi, license), source: source, label: integer ? 'counts' : 'intensity' });
    });
    return out;
  }

  /* ---------- NeXus NXmpes (h5wasm File object passed in) */
  function h5text(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'bigint') return Number(v);
    if (typeof v === 'string') return v;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (ArrayBuffer.isView(v) || Array.isArray(v)) {
      var arr = Array.from(v, function (x) { return typeof x === 'bigint' ? Number(x) : x; });
      if (arr.length === 1) return h5text(arr[0]);
      return arr;
    }
    return v;
  }
  function nexus(f, file, md5hex, doi, license) {
    var entry = f.get('entry'), nxdata = f.get('entry/data');
    if (!entry || !nxdata) throw new Error('no entry/data group: not a NeXus NXmpes file');
    var attr = function (o, k) { var a = o.attrs && o.attrs[k]; return a ? h5text(a.value) : undefined; };
    var sigName = attr(nxdata, 'signal') || 'data', signal = nxdata.get(sigName);
    var shape = signal.shape.slice();
    var data = { shape: shape, values: Float64Array.from(signal.value, Number) };
    var names = attr(nxdata, 'axes'); names = names === undefined ? [] : (Array.isArray(names) ? names : [names]);
    var ones = {}; nxdata.keys().forEach(function (k) { var o = nxdata.get(k); if (o && o.type === 'Dataset' && o.shape.length === 1) ones[k] = o; });
    var used = {}, axNames = [], notes = [];
    shape.forEach(function (n, dim) {
      var want = dim < names.length ? names[dim] : null, pick;
      if (want !== null && ones[want] && ones[want].shape[0] === n && !used[want]) pick = want;
      else {
        var cands = Object.keys(ones).filter(function (k) { return ones[k].shape[0] === n && !used[k]; });
        if (cands.length !== 1) throw new Error('cannot resolve the axis of dimension ' + dim + ' (length ' + n + '); \'axes\' names ' + pyRepr(want) + ', candidates ' + pyRepr(cands));
        pick = cands[0];
        notes.push('axis ' + dim + ': \'axes\' attribute names ' + pyRepr(want) + ', which is ' + (!ones[want] ? 'missing' : 'of another length') + '; used ' + pyStr(pick) + ', the only 1D dataset of length ' + n);
      }
      used[pick] = true; axNames.push(pick);
    });
    var axes = axNames.map(function (nm) { var ds = ones[nm], u = attr(ds, 'units'); u = u === undefined ? null : u;
      return { src: nm, unit_src: u, kind: classify(nm, u), values: Float64Array.from(ds.value, Number) }; });
    var meta = {};
    (function visit(g, prefix) {
      g.keys().forEach(function (k) {
        var o = g.get(k), path = prefix ? prefix + '/' + k : k;
        if (!o) return;
        if (o.type === 'Group') { visit(o, path); return; }
        if (o.type !== 'Dataset' || path.indexOf('data/') === 0 || path === 'user/email') return;
        var size = o.shape.reduce(function (a, b) { return a * b; }, 1);
        if (size > 32) return;
        var val = h5text(o.value), u = attr(o, 'units');
        meta[path] = u !== undefined ? { value: val, unit: u } : val;
      });
    })(entry, '');
    var o2 = orderAxes(data, axes); notes = notes.concat(o2.notes);
    var integer = isIntegerValued(o2.data.values), title = meta.entry_title || meta.title || '';
    var source = { converter: 'nxmpes_to_simarpes.py ' + VERSION, dataset_doi: doi, license: license, original_file: basename(file), original_md5: md5hex,
      nexus_definition: meta.definition === undefined ? null : meta.definition, title: title, signal: sigName,
      source_axes: o2.axes.map(function (a) { return a.src; }), source_axis_units: o2.axes.map(function (a) { return a.unit_src; }),
      integer_valued: integer, transformations: notes, nexus_metadata: meta };
    var summary = (title + ' | ' + basename(file) + ' | doi:' + doi + ' | ' + license).slice(0, 238);
    return [{ id: 'entry', data: o2.data, axes: o2.axes, title: title, summary: summary, source: source, label: integer ? 'counts' : 'intensity' }];
  }

  /* ---------- public API */
  var FORMATS = { '.ibw': 'scienta-igor', '.pxt': 'scienta-igor', '.pxp': 'scienta-igor', '.sp2': 'specs-sp2', '.xy': 'specs-xy', '.nxs': 'nexus', '.h5': 'nexus', '.hdf5': 'nexus', '.nx': 'nexus' };
  function detect(file) { return FORMATS[ext(file)] || null; }
  /* read(file, bytes, opts) -> [prepared dataset]; opts: {format, doi, license, h5wasm} */
  function read(file, bytes, opts) {
    opts = opts || {};
    var fmt = opts.format && opts.format !== 'auto' ? opts.format : detect(file), doi = opts.doi || '', license = opts.license || '', hex = md5(bytes);
    if (fmt === 'scienta-igor') {
      var waves = ext(file) === '.ibw' ? [readIbw(bytes)] : readPacked(bytes);
      var preps = waves.map(function (w) { return scientaWave(w, file, hex, doi, license); }).filter(Boolean);
      if (!preps.length) throw new Error('no 2D or 3D wave');
      preps.forEach(function (p) { p.suffix = preps.length === 1 ? '' : '_' + p.id.replace(/[^A-Za-z0-9_-]/g, '_'); });
      return preps;
    }
    if (fmt === 'specs-sp2') return specsSp2(bytes, file, hex, doi, license).map(function (p) { p.suffix = ''; return p; });
    if (fmt === 'specs-xy') return specsXy(bytes, file, hex, doi, license);
    if (fmt === 'nexus') {
      var H = opts.h5wasm; if (!H) throw new Error('reading HDF5 needs h5wasm');
      var tmp = '/conv_' + Math.random().toString(36).slice(2) + '.h5';
      H.FS.writeFile(tmp, bytes);
      var f = new H.File(tmp, 'r');
      try { return nexus(f, file, hex, doi, opts.license === undefined ? '' : license).map(function (p) { p.suffix = ''; return p; }); }
      finally { f.close(); try { H.FS.unlink(tmp); } catch (e) { /* ignore */ } }
    }
    throw new Error('unknown format for ' + basename(file) + ' (choose one)');
  }
  /* write(prep, H5W) -> {name, bytes} */
  function write(prep, file, H5W) { return { name: stem(file) + (prep.suffix || '') + '.h5', bytes: H5W.write(tree(prep)) }; }
  function describe(prep) {
    return { id: prep.id, shape: prep.data.shape.slice(), label: prep.label, title: prep.title,
      axes: prep.axes.map(function (a) { var i = axisInfo(a); return { label: i[0], unit: i[2], min: a.values[0], max: a.values[a.values.length - 1], n: a.values.length }; }),
      notes: prep.source.transformations.slice() };
  }
  return { VERSION: VERSION, read: read, write: write, describe: describe, detect: detect, md5: md5, readIbw: readIbw, readPacked: readPacked,
           pyFloat: pyFloat, number: number, _tree: tree };
})();
if (typeof module !== 'undefined') module.exports = ConvCore;
