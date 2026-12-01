/* Lifeboat Movies: reads and writes MP4 files (ISO/IEC 14496-12 and -14, and QuickTime .mov).
   The reader finds the frames and sound in a phone's video so WebCodecs can decode them.
   The writer puts the saved movie's frames and sound into an MP4 that starts playing straight
   away (the index goes before the data). No browser APIs, so the unit tests run it in Node. */
(function (root) {
  'use strict';

  const mp4 = {};

  // ---------- reading ----------

  const td = new TextDecoder('latin1');
  const u16 = (b, o) => (b[o] << 8) | b[o + 1];
  const u24 = (b, o) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
  const u32 = (b, o) => ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  const i32 = (b, o) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
  const i64 = (b, o) => i32(b, o) * 4294967296 + u32(b, o + 4);
  const fourcc = (b, o) => td.decode(b.subarray(o, o + 4));

  // Boxes inside b between start and end: {type, start (where the contents begin), end}.
  function boxes(b, start, end) {
    const out = [];
    let o = start;
    while (o + 8 <= end) {
      let size = u32(b, o);
      const type = fourcc(b, o + 4);
      let head = 8;
      if (size === 1) {
        if (o + 16 > end) break;
        size = u64(b, o + 8);
        head = 16;
      } else if (size === 0) {
        size = end - o;
      }
      if (size < head || o + size > end) break;
      out.push({ type, start: o + head, end: o + size });
      o += size;
    }
    return out;
  }

  function child(b, box, type) {
    return boxes(b, box.start, box.end).find((x) => x.type === type) || null;
  }

  function path(b, box, ...types) {
    let cur = box;
    for (const t of types) {
      cur = cur && child(b, cur, t);
    }
    return cur;
  }

  // Find a config box anywhere under a sample entry (QuickTime puts esds inside a 'wave' box).
  function deepFind(b, start, end, types, depth = 0) {
    for (const x of boxes(b, start, end)) {
      if (types.includes(x.type)) return x;
      if (depth < 3 && ['wave', 'sinf', 'schi'].includes(x.type)) {
        const inner = deepFind(b, x.start, x.end, types, depth + 1);
        if (inner) return inner;
      }
    }
    return null;
  }

  function hex2(n) {
    return n.toString(16).padStart(2, '0');
  }

  mp4.avcCodec = function (avcC) {
    return 'avc1.' + hex2(avcC[1]) + hex2(avcC[2]) + hex2(avcC[3]);
  };

  // ISO/IEC 14496-15 annex E.
  mp4.hevcCodec = function (hvcC, entry) {
    const b1 = hvcC[1];
    const space = ['', 'A', 'B', 'C'][b1 >> 6];
    const tier = (b1 >> 5) & 1 ? 'H' : 'L';
    const profile = b1 & 31;
    let compat = u32(hvcC, 2);
    let reversed = 0;
    for (let i = 0; i < 32; i++) {
      reversed = (reversed << 1) | (compat & 1);
      compat >>>= 1;
    }
    const level = hvcC[12];
    const cons = [];
    for (let i = 6; i < 12; i++) cons.push(hvcC[i]);
    while (cons.length && cons[cons.length - 1] === 0) cons.pop();
    let s = (entry === 'hev1' ? 'hev1' : 'hvc1') + '.' + space + profile + '.' + (reversed >>> 0).toString(16).toUpperCase() + '.' + tier + level;
    for (const c of cons) s += '.' + c.toString(16).toUpperCase();
    return s;
  };

  mp4.vp9Codec = function (vpcC) {
    // vpcC is a full box: version and flags first.
    const profile = vpcC[4];
    const level = vpcC[5];
    const depth = vpcC[6] >> 4;
    return 'vp09.' + String(profile).padStart(2, '0') + '.' + String(level).padStart(2, '0') + '.' + String(depth).padStart(2, '0');
  };

  mp4.av1Codec = function (av1C) {
    const profile = av1C[1] >> 5;
    const level = av1C[1] & 31;
    const tier = av1C[2] >> 7 ? 'H' : 'M';
    const high = (av1C[2] >> 6) & 1;
    const twelve = (av1C[2] >> 5) & 1;
    const depth = profile === 2 && high ? (twelve ? 12 : 10) : high ? 10 : 8;
    return 'av01.' + profile + '.' + String(level).padStart(2, '0') + tier + '.' + String(depth).padStart(2, '0');
  };

  // The AudioSpecificConfig and stream type inside an esds box.
  function readEsds(b, box) {
    let o = box.start + 4;
    const end = box.end;
    let oti = 0;
    let dsi = null;
    const len = () => {
      let n = 0;
      for (let i = 0; i < 4 && o < end; i++) {
        const c = b[o++];
        n = (n << 7) | (c & 0x7f);
        if (!(c & 0x80)) break;
      }
      return n;
    };
    while (o < end) {
      const tag = b[o++];
      const size = len();
      const next = o + size;
      if (tag === 0x03) {
        o += 2;
        const flags = b[o++];
        if (flags & 0x80) o += 2;
        if (flags & 0x40) o += 1 + b[o];
        if (flags & 0x20) o += 2;
        continue; // descend
      }
      if (tag === 0x04) {
        oti = b[o];
        o += 13;
        continue; // descend
      }
      if (tag === 0x05) dsi = b.slice(o, next);
      o = next;
    }
    return { oti, dsi };
  }

  function aacCodec(oti, asc) {
    if (oti === 0x69 || oti === 0x6b) return { codec: 'mp3', description: null };
    if (oti === 0x40 || oti === 0x66 || oti === 0x67 || oti === 0x68) {
      if (!asc || !asc.length) return { codec: 'mp4a.40.2', description: null };
      let aot = asc[0] >> 3;
      if (aot === 31) aot = 32 + (((asc[0] & 7) << 3) | (asc[1] >> 5));
      return { codec: 'mp4a.40.' + aot, description: asc };
    }
    return null;
  }

  // dOps (big-endian, in MP4) to OpusHead (little-endian, what decoders want).
  function opusHead(dOps) {
    const b = dOps;
    const channels = b[1];
    const head = new Uint8Array(19 + (b[10] ? 2 + channels : 0));
    head.set([79, 112, 117, 115, 72, 101, 97, 100], 0); // "OpusHead"
    head[8] = 1;
    head[9] = channels;
    head[10] = b[3];
    head[11] = b[2];
    head[12] = b[7];
    head[13] = b[6];
    head[14] = b[5];
    head[15] = b[4];
    head[16] = b[9];
    head[17] = b[8];
    head[18] = b[10];
    if (b[10]) head.set(b.subarray(11, 13 + channels), 19);
    return head;
  }

  function readTrack(b, trak, movieScale) {
    const tkhd = child(b, trak, 'tkhd');
    const mdia = child(b, trak, 'mdia');
    if (!tkhd || !mdia) return null;
    const mdhd = child(b, mdia, 'mdhd');
    const hdlr = child(b, mdia, 'hdlr');
    const stbl = path(b, mdia, 'minf', 'stbl');
    if (!mdhd || !hdlr || !stbl) return null;

    const tv = b[tkhd.start];
    const id = u32(b, tkhd.start + (tv === 1 ? 20 : 12));
    const m = tkhd.start + (tv === 1 ? 52 : 40);
    const fx = (o) => i32(b, o) / 65536;
    const a = fx(m);
    const bb = fx(m + 4);
    let rotation = Math.round((Math.atan2(bb, a) * 180) / Math.PI);
    rotation = ((rotation % 360) + 360) % 360;
    if (rotation % 90) rotation = 0;

    const mv = b[mdhd.start];
    const timescale = u32(b, mdhd.start + (mv === 1 ? 20 : 12)) || 1;
    const mediaDuration = mv === 1 ? u64(b, mdhd.start + 24) : u32(b, mdhd.start + 16);
    const handler = fourcc(b, hdlr.start + 8);
    const type = handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : handler;

    const track = { id, type, handler, timescale, rotation, duration: mediaDuration / timescale, codec: null, description: null, fourcc: '' };

    // The first sample entry says what the samples are.
    const stsd = child(b, stbl, 'stsd');
    if (stsd && u32(b, stsd.start + 4) > 0) {
      const entry = boxes(b, stsd.start + 8, stsd.end)[0];
      if (entry) {
        track.fourcc = entry.type;
        if (type === 'video') {
          track.width = u16(b, entry.start + 24);
          track.height = u16(b, entry.start + 26);
          const cfg = deepFind(b, entry.start + 78, entry.end, ['avcC', 'hvcC', 'vpcC', 'av1C']);
          if (cfg) {
            const data = b.slice(cfg.start, cfg.end);
            track.description = data;
            if (cfg.type === 'avcC') track.codec = mp4.avcCodec(data);
            if (cfg.type === 'hvcC') track.codec = mp4.hevcCodec(data, entry.type);
            if (cfg.type === 'vpcC') { track.codec = mp4.vp9Codec(data); track.description = null; }
            if (cfg.type === 'av1C') track.codec = mp4.av1Codec(data);
          }
        } else if (type === 'audio') {
          const version = u16(b, entry.start + 8);
          track.channels = u16(b, entry.start + 16);
          track.sampleRate = u32(b, entry.start + 24) >>> 16;
          let extra = 0;
          if (version === 1) extra = 16;
          if (version === 2) {
            extra = 36;
            const view = new DataView(b.buffer, b.byteOffset + entry.start + 32, 8);
            track.sampleRate = Math.round(view.getFloat64(0));
            track.channels = u32(b, entry.start + 40);
          }
          const cfg = deepFind(b, entry.start + 28 + extra, entry.end, ['esds', 'dOps']);
          if (cfg && cfg.type === 'esds') {
            const e = readEsds(b, cfg);
            const c = aacCodec(e.oti, e.dsi);
            if (c) Object.assign(track, c);
          } else if (cfg && cfg.type === 'dOps') {
            track.codec = 'opus';
            track.description = opusHead(b.slice(cfg.start, cfg.end));
          } else if (entry.type === '.mp3') {
            track.codec = 'mp3';
          }
        }
      }
    }

    // The sample tables.
    const t = (type) => child(b, stbl, type);
    const stsz = t('stsz');
    const stz2 = t('stz2');
    let n = 0;
    let sizes;
    if (stsz) {
      const fixed = u32(b, stsz.start + 4);
      n = u32(b, stsz.start + 8);
      sizes = new Uint32Array(n);
      for (let i = 0; i < n; i++) sizes[i] = fixed || u32(b, stsz.start + 12 + i * 4);
    } else if (stz2) {
      const field = b[stz2.start + 7];
      n = u32(b, stz2.start + 8);
      sizes = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        const o = stz2.start + 12;
        if (field === 16) sizes[i] = u16(b, o + i * 2);
        else if (field === 8) sizes[i] = b[o + i];
        else sizes[i] = (b[o + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15;
      }
    }
    track.sampleCount = n;
    track.samples = null;
    if (!n) return track;

    const offsets = new Float64Array(n);
    const stco = t('stco');
    const co64 = t('co64');
    const stsc = t('stsc');
    const chunkCount = stco ? u32(b, stco.start + 4) : co64 ? u32(b, co64.start + 4) : 0;
    const chunkOffset = (c) => (stco ? u32(b, stco.start + 8 + c * 4) : u64(b, co64.start + 8 + c * 8));
    const runs = [];
    if (stsc) {
      const count = u32(b, stsc.start + 4);
      for (let i = 0; i < count; i++) runs.push([u32(b, stsc.start + 8 + i * 12) - 1, u32(b, stsc.start + 12 + i * 12)]);
    }
    let s = 0;
    for (let r = 0; r < runs.length && s < n; r++) {
      const firstChunk = runs[r][0];
      const lastChunk = r + 1 < runs.length ? runs[r + 1][0] : chunkCount;
      for (let c = firstChunk; c < lastChunk && s < n; c++) {
        let o = chunkOffset(c);
        for (let k = 0; k < runs[r][1] && s < n; k++) {
          offsets[s] = o;
          o += sizes[s];
          s++;
        }
      }
    }

    const dts = new Float64Array(n);
    const stts = t('stts');
    let d = 0;
    s = 0;
    if (stts) {
      const count = u32(b, stts.start + 4);
      for (let i = 0; i < count && s < n; i++) {
        const c = u32(b, stts.start + 8 + i * 8);
        const delta = u32(b, stts.start + 12 + i * 8);
        for (let k = 0; k < c && s < n; k++) {
          dts[s++] = d;
          d += delta;
        }
      }
    }
    const endTicks = d;
    for (; s < n; s++) dts[s] = d;

    const cts = Float64Array.from(dts);
    const ctts = t('ctts');
    if (ctts) {
      const version = b[ctts.start];
      const count = u32(b, ctts.start + 4);
      s = 0;
      for (let i = 0; i < count && s < n; i++) {
        const c = u32(b, ctts.start + 8 + i * 8);
        const off = version === 1 ? i32(b, ctts.start + 12 + i * 8) : u32(b, ctts.start + 12 + i * 8);
        for (let k = 0; k < c && s < n; k++) cts[s++] += off;
      }
    }

    const sync = new Uint8Array(n);
    const stss = t('stss');
    if (stss) {
      const count = u32(b, stss.start + 4);
      for (let i = 0; i < count; i++) {
        const k = u32(b, stss.start + 8 + i * 4) - 1;
        if (k >= 0 && k < n) sync[k] = 1;
      }
    } else {
      sync.fill(1);
    }

    // The edit list says which part of the media is shown, and when.
    let mediaStart = 0;
    let delay = 0;
    const elst = path(b, trak, 'edts', 'elst');
    if (elst) {
      const v = b[elst.start];
      const count = u32(b, elst.start + 4);
      const size = v === 1 ? 20 : 12;
      for (let i = 0; i < count; i++) {
        const o = elst.start + 8 + i * size;
        const segment = v === 1 ? u64(b, o) : u32(b, o);
        const time = v === 1 ? i64(b, o + 8) : i32(b, o + 4);
        if (time === -1) {
          delay += segment / movieScale;
        } else {
          mediaStart = time;
          break;
        }
      }
    }
    const pts = new Float64Array(n);
    for (let i = 0; i < n; i++) pts[i] = (cts[i] - mediaStart) / timescale + delay;
    const durations = new Float64Array(n);
    for (let i = 0; i < n; i++) durations[i] = ((i + 1 < n ? dts[i + 1] : endTicks) - dts[i]) / timescale;

    track.samples = { offset: offsets, size: sizes, pts, dts, duration: durations, sync };
    return track;
  }

  // read(offset, length) gives back a Promise of a Uint8Array; size is the file size.
  mp4.parse = async function (read, size) {
    let pos = 0;
    let moov = null;
    let fragmented = false;
    let brand = '';
    for (let guard = 0; pos + 8 <= size && guard < 100000; guard++) {
      const head = await read(pos, Math.min(16, size - pos));
      if (head.length < 8) break;
      let boxSize = u32(head, 0);
      const type = fourcc(head, 4);
      let headLen = 8;
      if (boxSize === 1) {
        if (head.length < 16) break;
        boxSize = u64(head, 8);
        headLen = 16;
      } else if (boxSize === 0) {
        boxSize = size - pos;
      }
      if (boxSize < headLen) break;
      if (guard === 0 && type !== 'ftyp' && !['moov', 'mdat', 'free', 'wide', 'skip', 'pnot'].includes(type)) throw new Error('Not an MP4 file');
      if (type === 'ftyp') brand = fourcc(await read(pos + 8, 4), 0);
      if (type === 'moov') {
        if (boxSize > 512 * 1024 * 1024) throw new Error('The index is too big');
        moov = await read(pos + headLen, boxSize - headLen);
      }
      if (type === 'moof' || type === 'mvex') fragmented = true;
      pos += boxSize;
    }
    if (!moov) throw new Error('No index (moov) found');
    const root = { start: 0, end: moov.length };
    if (child(moov, root, 'mvex')) fragmented = true;
    const mvhd = child(moov, root, 'mvhd');
    const mv = mvhd ? moov[mvhd.start] : 0;
    const movieScale = mvhd ? u32(moov, mvhd.start + (mv === 1 ? 20 : 12)) || 1000 : 1000;
    const movieDuration = mvhd ? (mv === 1 ? u64(moov, mvhd.start + 24) : u32(moov, mvhd.start + 16)) / movieScale : 0;
    const tracks = boxes(moov, 0, moov.length).filter((x) => x.type === 'trak').map((x) => readTrack(moov, x, movieScale)).filter(Boolean);
    return { brand, fragmented, duration: movieDuration, tracks };
  };

  // Which sample to start decoding from so the frame shown at `time` can be made:
  // the last keyframe at or before it.
  mp4.syncBefore = function (track, time) {
    const s = track.samples;
    if (!track._sync) {
      const list = [];
      for (let i = 0; i < track.sampleCount; i++) if (s.sync[i]) list.push(i);
      track._sync = Int32Array.from(list.length ? list : [0]);
    }
    const sync = track._sync;
    let lo = 0;
    let hi = sync.length - 1;
    if (s.pts[sync[0]] > time + 1e-6) return sync[0];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s.pts[sync[mid]] <= time + 1e-6) lo = mid; else hi = mid - 1;
    }
    return sync[lo];
  };

  // ---------- writing ----------

  function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  const B = {
    u8: (v) => Uint8Array.of(v & 255),
    u16: (v) => Uint8Array.of((v >> 8) & 255, v & 255),
    u24: (v) => Uint8Array.of((v >> 16) & 255, (v >> 8) & 255, v & 255),
    u32: (v) => Uint8Array.of((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255),
    u64: (v) => concat([B.u32(Math.floor(v / 4294967296)), B.u32(v >>> 0)]),
    str: (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255),
    zero: (n) => new Uint8Array(n),
  };

  function box(type, ...parts) {
    const body = concat(parts.filter(Boolean));
    return concat([B.u32(body.length + 8), B.str(type), body]);
  }

  function fullBox(type, version, flags, ...parts) {
    return box(type, B.u8(version), B.u24(flags), ...parts);
  }

  const MATRIX = concat([B.u32(0x00010000), B.u32(0), B.u32(0), B.u32(0), B.u32(0x00010000), B.u32(0), B.u32(0), B.u32(0), B.u32(0x40000000)]);

  function descriptor(tag, body) {
    const n = body.length;
    return concat([B.u8(tag), Uint8Array.of(0x80 | ((n >> 21) & 127), 0x80 | ((n >> 14) & 127), 0x80 | ((n >> 7) & 127), n & 127), body]);
  }

  function esds(asc, bitrate, trackId) {
    const dsi = descriptor(0x05, asc);
    const dcd = descriptor(0x04, concat([B.u8(0x40), B.u8(0x15), B.u24(0), B.u32(bitrate), B.u32(bitrate), dsi]));
    const sl = descriptor(0x06, B.u8(0x02));
    return fullBox('esds', 0, 0, descriptor(0x03, concat([B.u16(trackId), B.u8(0), dcd, sl])));
  }

  // OpusHead (little-endian) to dOps (big-endian).
  function dOps(head, channels, sampleRate) {
    let ch = channels;
    let preSkip = 312;
    let rate = sampleRate;
    let gain = 0;
    let family = 0;
    let table = null;
    if (head && head.length >= 19 && B.str('OpusHead').every((c, i) => head[i] === c)) {
      ch = head[9];
      preSkip = head[10] | (head[11] << 8);
      rate = (head[12] | (head[13] << 8) | (head[14] << 16) | (head[15] << 24)) >>> 0;
      gain = head[16] | (head[17] << 8);
      family = head[18];
      if (family && head.length >= 21 + ch) table = head.slice(19, 21 + ch);
    }
    return box('dOps', B.u8(0), B.u8(ch), B.u16(preSkip), B.u32(rate), B.u16(gain), B.u8(family), table);
  }

  function vpcC(codec) {
    const p = String(codec).split('.');
    const profile = Number(p[1]) || 0;
    const level = Number(p[2]) || 40;
    const depth = Number(p[3]) || 8;
    return fullBox('vpcC', 1, 0, B.u8(profile), B.u8(level), B.u8((depth << 4) | (1 << 1)), B.u8(1), B.u8(1), B.u8(1), B.u16(0));
  }

  function visualEntry(cfg) {
    const codec = String(cfg.codec);
    let type;
    let config;
    if (codec.startsWith('avc1') || codec.startsWith('avc3')) { type = 'avc1'; config = box('avcC', cfg.description); }
    else if (codec.startsWith('hvc1') || codec.startsWith('hev1')) { type = 'hvc1'; config = box('hvcC', cfg.description); }
    else if (codec.startsWith('vp09')) { type = 'vp09'; config = vpcC(codec); }
    else if (codec.startsWith('av01')) { type = 'av01'; config = box('av1C', cfg.description); }
    else throw new Error('Unsupported video codec ' + codec);
    if (type !== 'vp09' && !(cfg.description && cfg.description.length)) throw new Error('Missing ' + type + ' configuration');
    const name = B.zero(32);
    return box(type, B.zero(6), B.u16(1), B.zero(16), B.u16(cfg.width), B.u16(cfg.height),
      B.u32(0x00480000), B.u32(0x00480000), B.u32(0), B.u16(1), name, B.u16(0x0018), B.u16(0xffff), config,
      box('pasp', B.u32(1), B.u32(1)));
  }

  function audioEntry(cfg, trackId) {
    const codec = String(cfg.codec);
    const head = (type) => [B.zero(6), B.u16(1), B.zero(8), B.u16(cfg.channels), B.u16(16), B.u16(0), B.u16(0), B.u32((cfg.sampleRate << 16) >>> 0)];
    if (codec.startsWith('mp4a')) {
      if (!(cfg.description && cfg.description.length)) throw new Error('Missing AAC configuration');
      return box('mp4a', ...head(), esds(cfg.description, cfg.bitrate || 160000, trackId));
    }
    if (codec === 'opus') return box('Opus', ...head(), dOps(cfg.description, cfg.channels, cfg.sampleRate));
    throw new Error('Unsupported audio codec ' + codec);
  }

  // Run-length lists for stts and stsc.
  function runs(values) {
    const out = [];
    for (const v of values) {
      const last = out[out.length - 1];
      if (last && last[1] === v) last[0]++;
      else out.push([1, v]);
    }
    return out;
  }

  class Track {
    constructor(id, kind, cfg, timescale) {
      this.id = id;
      this.kind = kind;
      this.cfg = cfg;
      this.timescale = timescale;
      this.samples = []; // {data, ts (µs), dur (µs), key}
    }
  }

  // new Muxer({video: {codec, width, height, description}, audio: {codec, sampleRate, channels, description, bitrate}})
  // add('video' | 'audio', {data: Uint8Array, timestamp: µs, duration: µs, key: boolean})
  // finish() gives back the parts of the file, for new Blob(parts).
  class Muxer {
    constructor(opts) {
      this.tracks = [];
      if (opts.video) this.tracks.push(new Track(this.tracks.length + 1, 'video', opts.video, 90000));
      if (opts.audio) this.tracks.push(new Track(this.tracks.length + 1, 'audio', opts.audio, opts.audio.sampleRate));
      this.chunkSeconds = opts.chunkSeconds || 0.5;
    }

    track(kind) {
      return this.tracks.find((t) => t.kind === kind);
    }

    add(kind, s) {
      const t = this.track(kind);
      if (!t) throw new Error('No ' + kind + ' track');
      t.samples.push({ data: s.data, ts: s.timestamp, dur: s.duration, key: !!s.key });
    }

    // Ticks for each sample from its time; the order they were added is the decode order.
    timing(t) {
      const n = t.samples.length;
      const toTicks = (us) => Math.round((us * t.timescale) / 1e6);
      const pts = t.samples.map((s) => toTicks(s.ts));
      const sorted = pts.slice().sort((a, b) => a - b);
      const first = sorted[0] || 0;
      const dts = sorted.map((v) => v - first);
      const durs = new Array(n);
      for (let i = 0; i < n; i++) {
        durs[i] = i + 1 < n ? dts[i + 1] - dts[i] : Math.max(1, toTicks(t.samples[i].dur || 0) || (n > 1 ? durs[i - 1] : 1));
      }
      const offsets = pts.map((v, i) => v - first - dts[i]);
      const total = dts.length ? dts[n - 1] + durs[n - 1] : 0;
      return { durs, offsets, total, startUs: (first * 1e6) / t.timescale };
    }

    finish() {
      const tracks = this.tracks.filter((t) => t.samples.length);
      if (!tracks.length) throw new Error('Nothing to save');
      const timings = new Map(tracks.map((t) => [t, this.timing(t)]));

      // Interleave the tracks in short chunks so the movie streams well.
      const chunks = []; // {track, first sample index, count, time}
      for (const t of tracks) {
        const tm = timings.get(t);
        let start = 0;
        let ticks = 0;
        let chunkStart = 0;
        for (let i = 0; i < t.samples.length; i++) {
          if (i > start && ticks - chunkStart >= this.chunkSeconds * t.timescale) {
            chunks.push({ track: t, first: start, count: i - start, time: chunkStart / t.timescale });
            start = i;
            chunkStart = ticks;
          }
          ticks += tm.durs[i];
        }
        chunks.push({ track: t, first: start, count: t.samples.length - start, time: chunkStart / t.timescale });
      }
      chunks.sort((a, b) => a.time - b.time || a.track.id - b.track.id);

      let dataSize = 0;
      for (const t of tracks) for (const s of t.samples) dataSize += s.data.length;
      const big = dataSize + 1e6 > 0xffffffff;
      const mdatHead = big ? 16 : 8;

      const build = (mdatStart) => {
        // Where each chunk lands in the file.
        let o = mdatStart + mdatHead;
        for (const c of chunks) {
          c.offset = o;
          for (let i = c.first; i < c.first + c.count; i++) o += c.track.samples[i].data.length;
        }
        const movieDuration = Math.max(...tracks.map((t) => (timings.get(t).total / t.timescale) * 1000));
        const traks = tracks.map((t) => this.trak(t, timings.get(t), chunks.filter((c) => c.track === t), big));
        const mvhd = fullBox('mvhd', 0, 0, B.u32(0), B.u32(0), B.u32(1000), B.u32(Math.round(movieDuration)), B.u32(0x00010000), B.u16(0x0100), B.zero(10), MATRIX, B.zero(24), B.u32(tracks.length + 1));
        return box('moov', mvhd, ...traks);
      };

      const ftyp = box('ftyp', B.str('isom'), B.u32(0x200), B.str('isom'), B.str('iso2'), B.str(tracks.some((t) => String(t.cfg.codec).startsWith('avc')) ? 'avc1' : 'iso6'), B.str('mp41'));
      const guess = build(ftyp.length + 1000);
      const moov = build(ftyp.length + guess.length);
      if (moov.length !== guess.length) throw new Error('Index size changed');
      const mdat = big ? concat([B.u32(1), B.str('mdat'), B.u64(dataSize + 16)]) : concat([B.u32(dataSize + 8), B.str('mdat')]);
      const parts = [ftyp, moov, mdat];
      for (const c of chunks) for (let i = c.first; i < c.first + c.count; i++) parts.push(c.track.samples[i].data);
      return parts;
    }

    trak(t, tm, chunks, big) {
      const video = t.kind === 'video';
      const n = t.samples.length;
      const mediaDuration = tm.total;
      const movieDuration = Math.round((mediaDuration / t.timescale) * 1000);
      const tkhd = fullBox('tkhd', 0, 3, B.u32(0), B.u32(0), B.u32(t.id), B.u32(0), B.u32(movieDuration), B.zero(8),
        B.u16(0), B.u16(video ? 0 : 1), B.u16(video ? 0 : 0x0100), B.u16(0), MATRIX,
        B.u32(video ? t.cfg.width * 65536 : 0), B.u32(video ? t.cfg.height * 65536 : 0));
      const mdhd = fullBox('mdhd', 0, 0, B.u32(0), B.u32(0), B.u32(t.timescale), B.u32(mediaDuration), B.u16(0x55c4), B.u16(0));
      const hdlr = fullBox('hdlr', 0, 0, B.u32(0), B.str(video ? 'vide' : 'soun'), B.zero(12), B.str(video ? 'VideoHandler\0' : 'SoundHandler\0'));
      const head = video ? fullBox('vmhd', 0, 1, B.zero(8)) : fullBox('smhd', 0, 0, B.zero(4));
      const dinf = box('dinf', fullBox('dref', 0, 0, B.u32(1), fullBox('url ', 0, 1)));
      const entry = video ? visualEntry(t.cfg) : audioEntry(t.cfg, t.id);
      const stsd = fullBox('stsd', 0, 0, B.u32(1), entry);
      const sttsRuns = runs(tm.durs);
      const stts = fullBox('stts', 0, 0, B.u32(sttsRuns.length), ...sttsRuns.map(([c, v]) => concat([B.u32(c), B.u32(v)])));
      let ctts = null;
      if (tm.offsets.some((v) => v !== 0)) {
        const r = runs(tm.offsets);
        ctts = fullBox('ctts', 1, 0, B.u32(r.length), ...r.map(([c, v]) => concat([B.u32(c), B.u32(v >>> 0)])));
      }
      let stss = null;
      if (video && t.samples.some((s) => !s.key)) {
        const keys = [];
        t.samples.forEach((s, i) => { if (s.key) keys.push(i + 1); });
        stss = fullBox('stss', 0, 0, B.u32(keys.length), ...keys.map((k) => B.u32(k)));
      }
      const stscRuns = [];
      chunks.forEach((c, i) => {
        const last = stscRuns[stscRuns.length - 1];
        if (!last || last[1] !== c.count) stscRuns.push([i + 1, c.count]);
      });
      const stsc = fullBox('stsc', 0, 0, B.u32(stscRuns.length), ...stscRuns.map(([f, c]) => concat([B.u32(f), B.u32(c), B.u32(1)])));
      const sizes = new Uint8Array(n * 4);
      t.samples.forEach((s, i) => sizes.set(B.u32(s.data.length), i * 4));
      const stsz = fullBox('stsz', 0, 0, B.u32(0), B.u32(n), sizes);
      const stco = big
        ? fullBox('co64', 0, 0, B.u32(chunks.length), ...chunks.map((c) => B.u64(c.offset)))
        : fullBox('stco', 0, 0, B.u32(chunks.length), ...chunks.map((c) => B.u32(c.offset)));
      const stbl = box('stbl', stsd, stts, ctts, stss, stsc, stsz, stco);
      const minf = box('minf', head, dinf, stbl);
      const mdia = box('mdia', mdhd, hdlr, minf);
      // Start each track at its first sample's time, so sound and pictures line up.
      let edts = null;
      if (tm.startUs > 1000) {
        const delay = Math.round(tm.startUs / 1000);
        edts = box('edts', fullBox('elst', 0, 0, B.u32(2), B.u32(delay), B.u32(0xffffffff), B.u32(0x00010000), B.u32(movieDuration), B.u32(0), B.u32(0x00010000)));
      }
      return box('trak', tkhd, edts, mdia);
    }
  }

  mp4.Muxer = Muxer;
  mp4.concat = concat;

  if (typeof module === 'object' && module.exports) module.exports = mp4;
  else root.LM = Object.assign(root.LM || {}, { mp4 });
})(typeof globalThis !== 'undefined' ? globalThis : this);
