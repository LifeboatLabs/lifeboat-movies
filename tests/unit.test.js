// Run: node tests/unit.test.js   (no dependencies; the MP4 tests use ffmpeg when it's installed)
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const core = require('../src/core.js');
const mp4 = require('../src/mp4.js');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const has = (cmd) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0;
const FFMPEG = has('ffmpeg') && has('ffprobe');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-'));

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
}
function probe(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-print_format', 'json', file]).toString());
}
function frameHashes(file, stream) {
  const out = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:' + stream, '-f', 'framemd5', '-']).toString();
  return out.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').pop().trim());
}
function reader(file) {
  const buf = fs.readFileSync(file);
  return { size: buf.length, read: async (o, n) => new Uint8Array(buf.buffer, buf.byteOffset + o, Math.min(n, buf.length - o)).slice() };
}
async function parseFile(file) {
  const r = reader(file);
  return mp4.parse(r.read, r.size);
}
async function remux(file, out) {
  const r = reader(file);
  const movie = await mp4.parse(r.read, r.size);
  const v = movie.tracks.find((t) => t.type === 'video');
  const a = movie.tracks.find((t) => t.type === 'audio');
  const mux = new mp4.Muxer({
    video: v && { codec: v.codec, width: v.width, height: v.height, description: v.description },
    audio: a && { codec: a.codec, sampleRate: a.sampleRate, channels: a.channels, description: a.description },
  });
  for (const t of [v, a].filter(Boolean)) {
    const s = t.samples;
    for (let i = 0; i < t.sampleCount; i++) {
      mux.add(t.type, { data: await r.read(s.offset[i], s.size[i]), timestamp: Math.round(Math.max(0, s.pts[i]) * 1e6), duration: Math.round(s.duration[i] * 1e6), key: !!s.sync[i] });
    }
  }
  const parts = mux.finish();
  fs.writeFileSync(out, Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.length))));
  return movie;
}

// ---------- core ----------

function project(...items) {
  const p = core.newProject();
  core.addMedia(p, { id: 'v1', kind: 'video', name: 'beach.mp4', duration: 12, width: 1920, height: 1080, lastModified: 3 });
  core.addMedia(p, { id: 'p1', kind: 'photo', name: 'cake.jpg', width: 4032, height: 3024, lastModified: 1 });
  core.addMedia(p, { id: 'p2', kind: 'photo', name: 'Rex.jpg', width: 3024, height: 4032, lastModified: 2 });
  core.addMedia(p, { id: 's1', kind: 'audio', name: 'song.mp3', duration: 40 });
  p.items = items;
  return p;
}

test('output sizes are even and the right shape', () => {
  assert.deepEqual(core.outputSize('16:9', 1080), { width: 1920, height: 1080 });
  assert.deepEqual(core.outputSize('16:9', 480), { width: 854, height: 480 });
  assert.deepEqual(core.outputSize('9:16', 720), { width: 720, height: 1280 });
  assert.deepEqual(core.outputSize('1:1', 1080), { width: 1080, height: 1080 });
  assert.deepEqual(core.outputSize('4:3', 1080), { width: 1440, height: 1080 });
  for (const a of Object.keys(core.ASPECTS)) for (const q of Object.keys(core.QUALITIES)) {
    const s = core.outputSize(a, q);
    assert.equal(s.width % 2, 0);
    assert.equal(s.height % 2, 0);
  }
});

test('times and sizes read naturally', () => {
  assert.equal(core.timecode(65.4), '1:05');
  assert.equal(core.timecode(65.46, true), '1:05.4');
  assert.equal(core.timecode(5, true), '0:05.0');
  assert.equal(core.friendlyLength(65), '1 min 5 s');
  assert.equal(core.friendlyLength(120), '2 min');
  assert.equal(core.friendlyLength(9.6), '10 s');
  assert.equal(core.friendlySize(45e6), '45 MB');
  assert.equal(core.friendlySize(2.4e6), '2.4 MB');
  assert.equal(core.fileName('Mia: 7th birthday?', 'mp4'), 'Mia 7th birthday.mp4');
  assert.equal(core.fileName('...', 'mp4'), 'My movie.mp4');
});

test('files are sorted into videos, photos and music', () => {
  assert.equal(core.kindOf('video/mp4', 'a.mp4'), 'video');
  assert.equal(core.kindOf('', 'IMG_0001.MOV'), 'video');
  assert.equal(core.kindOf('image/jpeg', 'a.jpg'), 'photo');
  assert.equal(core.kindOf('', 'IMG_0002.HEIC'), 'photo');
  assert.equal(core.kindOf('audio/mpeg', 'a.mp3'), 'audio');
  assert.equal(core.kindOf('application/pdf', 'a.pdf'), null);
});

test('transitions overlap clips and never more than two clips show at once', () => {
  const p = project();
  const a = core.makeItem(p, 'p1');
  const b = core.makeItem(p, 'v1');
  const c = core.makeItem(p, 'p2');
  b.transition = { type: 'fade', duration: 1 };
  c.transition = { type: 'star', duration: 4 }; // longer than half a 5 s photo: becomes 2.5
  p.items = [a, b, c];
  const lay = core.layout(p);
  assert.deepEqual(lay.durs, [5, 12, 5]);
  assert.deepEqual(lay.overlaps, [0, 1, 2.5]);
  assert.deepEqual(lay.starts, [0, 4, 13.5]);
  assert.equal(lay.total, 18.5);
  assert.deepEqual(core.at(lay, 2), { a: 0, la: 2, b: null, lb: 0, p: 0 });
  const mid = core.at(lay, 4.5);
  assert.equal(mid.a, 0);
  assert.equal(mid.b, 1);
  assert.equal(mid.p, 0.5);
  assert.equal(core.at(lay, 5).a, 1);
  assert.equal(core.at(lay, 5).b, null);
  assert.equal(core.at(lay, 99).a, 2);
  // Check every moment: what's on screen is the clip whose span covers it.
  for (let k = 0; k / 20 < lay.total; k++) {
    const t = k / 20;
    const at = core.at(lay, t);
    const covering = lay.starts.map((s, i) => (t >= s && t < s + lay.durs[i] ? i : -1)).filter((i) => i >= 0);
    assert.ok(covering.length <= 2);
    assert.deepEqual(covering, at.b == null ? [at.a] : [at.a, at.b]);
  }
});

test('clip sound fades across transitions and music fades at the end', () => {
  const p = project();
  const a = core.makeItem(p, 'v1');
  const b = core.makeItem(p, 'v1');
  b.transition = { type: 'fade', duration: 2 };
  p.items = [a, b];
  const lay = core.layout(p);
  assert.equal(core.clipFade(lay, 0, 5), 1);
  assert.equal(core.clipFade(lay, 0, 11), 0.5);
  assert.equal(core.clipFade(lay, 1, 0.5), 0.25);
  assert.equal(core.musicFade(20, 19), 0.5);
  assert.equal(core.musicFade(20, 10), 1);
  assert.deepEqual(core.gains(0.5), { video: 1, music: 1 });
  assert.deepEqual(core.gains(0), { video: 1, music: 0 });
  assert.deepEqual(core.gains(0.75), { video: 0.5, music: 1 });
});

test('songs play one after another and stop with the movie', () => {
  const p = project();
  core.addMusic(p, 's1');
  core.addMusic(p, 's1');
  p.music[0].in = 10; // starts 10 s into the song
  const lay = core.musicLayout(p, 50);
  assert.equal(lay.length, 2);
  assert.deepEqual([lay[0].start, lay[0].in, lay[0].end], [0, 10, 30]);
  assert.deepEqual([lay[1].start, lay[1].end], [30, 50]);
  assert.equal(core.musicLayout(p, 20).length, 1);
  assert.equal(core.addMusic(p, 'p1'), null);
});

test('moving, removing, splitting and duplicating clips', () => {
  const p = project();
  const [a, b, c] = [core.makeItem(p, 'p1'), core.makeItem(p, 'v1'), core.makeItem(p, 'p2')];
  b.transition = { type: 'fade', duration: 1 };
  c.transition = { type: 'wipe', duration: 1 };
  p.items = [a, b, c];
  core.moveItem(p, 1, 0); // b to the front
  assert.deepEqual(p.items.map((x) => x.id), [b.id, a.id, c.id]);
  assert.equal(p.items[0].transition, null);
  core.moveItem(p, 0, 3); // b to the end
  assert.deepEqual(p.items.map((x) => x.id), [a.id, c.id, b.id]);
  core.removeItem(p, 0);
  assert.equal(p.items[0].id, c.id);
  assert.equal(p.items[0].transition, null);

  b.effects = ['sepia', 'fadeinblack', 'fadeoutblack'];
  const i = p.items.indexOf(b);
  assert.equal(core.splitItem(p, i, 0.2), false); // too close to the start
  assert.equal(core.splitItem(p, i, 4), true);
  const [first, second] = p.items.slice(i, i + 2);
  assert.deepEqual([first.in, first.out, second.in, second.out], [0, 4, 4, 12]);
  assert.deepEqual(first.effects, ['sepia', 'fadeinblack']);
  assert.deepEqual(second.effects, ['sepia', 'fadeoutblack']);
  assert.equal(second.transition, null);
  assert.notEqual(first.id, second.id);
  assert.equal(core.splitItem(p, 0, 2), false); // photos don't split

  const n = p.items.length;
  const at = core.duplicateItem(p, 0);
  assert.equal(p.items.length, n + 1);
  assert.notEqual(p.items[at].id, p.items[0].id);
});

test('trimming keeps a clip at least half a second long', () => {
  const p = project();
  const v = core.makeItem(p, 'v1');
  core.setTrim(v, 3, 8, 12);
  assert.deepEqual([v.in, v.out], [3, 8]);
  core.setTrim(v, 7.9, v.out, 12);
  assert.deepEqual([v.in, v.out], [7.9, 8.4]);
  core.setTrim(v, v.in, 2, 12);
  assert.deepEqual([v.in, v.out], [7.9, 8.4]);
  core.setTrim(v, 20, 30, 12);
  assert.deepEqual([v.in, v.out], [11.5, 12]);
});

test('effects in the same group replace each other', () => {
  const p = project();
  const it = core.makeItem(p, 'p1');
  core.toggleEffect(it, 'sepia');
  core.toggleEffect(it, 'blur');
  core.toggleEffect(it, 'bw');
  assert.deepEqual(it.effects, ['blur', 'bw']);
  core.toggleEffect(it, 'bw');
  assert.deepEqual(it.effects, ['blur']);
  assert.equal(core.toggleEffect(it, 'nonsense'), false);
});

test('transitions can be set, cleared and set everywhere', () => {
  const p = project();
  p.items = [core.makeItem(p, 'p1'), core.makeItem(p, 'p2'), core.makeItem(p, 'v1')];
  core.setTransition(p, 0, 'fade');
  assert.equal(p.items[0].transition, null);
  core.setTransition(p, 1, 'heart', 1.26);
  assert.deepEqual(p.items[1].transition, { type: 'heart', duration: 1.3 });
  core.setTransition(p, 1, null);
  assert.equal(p.items[1].transition, null);
  core.setAllTransitions(p, 'star', 1);
  assert.deepEqual(p.items.map((x) => x.transition && x.transition.type), [null, 'star', 'star']);
});

test('titles and credits are made with safe settings', () => {
  const t = core.makeTitle({ text: 'Mia is 7', style: 'nope', anim: 'spin', bg: 'red' });
  assert.equal(t.kind, 'title');
  assert.equal(t.style, 'classic');
  assert.equal(t.anim, 'spin');
  assert.equal(t.bg, core.BACKGROUNDS[0]);
  const c = core.makeCredits({ text: 'Starring\nMia\nRex\n\nFilmed in\nCornwall' });
  assert.equal(c.duration, 9.5);
  assert.equal(core.creditsDuration('x'), 6);
  assert.equal(core.makeCaption({ place: 'middle' }).place, 'middle');
});

test('AutoMovie puts everything in date order with a title, credits and music', () => {
  const p = project();
  p.media.s1.duration = 30;
  assert.equal(core.autoMovie(p, { style: 'party', title: 'Our summer' }), true);
  const kinds = p.items.map((x) => x.kind);
  assert.deepEqual(kinds, ['title', 'photo', 'photo', 'video', 'credits']);
  assert.equal(p.items[0].text, 'Our summer');
  assert.deepEqual(p.items.slice(1, 3).map((x) => x.mediaId), ['p1', 'p2']); // oldest first
  assert.equal(p.items[0].transition, null);
  assert.ok(p.items.slice(1).every((x) => x.transition && core.transition(x.transition.type)));
  assert.equal(p.music.length, 1);
  // The photos stretch so the movie is about as long as the song (30 s)...
  assert.ok(Math.abs(core.layout(p).total - 30) < 0.5, 'total ' + core.layout(p).total);
  // ...but not without limit.
  p.media.s1.duration = 300;
  core.autoMovie(p, { style: 'party' });
  assert.ok(p.items.filter((x) => x.kind === 'photo').every((x) => x.duration === 7.2));

  const old = project();
  core.autoMovie(old, { style: 'oldmovie' });
  assert.ok(old.items.every((x) => x.effects.includes('oldfilm')));
  assert.equal(old.items[0].style, 'typewriter');

  const mv = project();
  mv.media.v1.duration = 60;
  core.autoMovie(mv, { style: 'music' });
  const video = mv.items.find((x) => x.kind === 'video');
  assert.deepEqual([video.in, video.out], [27, 33]); // the middle of a long video

  const empty = core.newProject();
  core.addMedia(empty, { id: 's', kind: 'audio', name: 'a.mp3', duration: 3 });
  assert.equal(core.autoMovie(empty, {}), false);
});

test('AutoMovie suggests a title from the dates', () => {
  const d = (y, m, day) => new Date(y, m - 1, day).getTime();
  assert.equal(core.suggestTitle([d(2026, 7, 1), d(2026, 8, 20)]), 'Summer 2026');
  assert.equal(core.suggestTitle([d(2026, 10, 20)]), 'Autumn 2026');
  assert.equal(core.suggestTitle([d(2026, 12, 20), d(2027, 1, 5), d(2027, 1, 9)]), 'Winter 2026');
  assert.equal(core.suggestTitle([d(2026, 1, 20), d(2026, 9, 5)]), '2026');
  assert.equal(core.suggestTitle([d(2025, 6, 1), d(2026, 9, 5)]), '2025 to 2026');
  assert.equal(core.suggestTitle([]), 'My movie');
});

test('damaged or odd saves load safely', () => {
  assert.deepEqual(core.cleanProject(null), core.newProject());
  const p = core.cleanProject({
    name: 'x'.repeat(500), aspect: '99:1', fit: 'blur', balance: 9,
    media: { a: { id: 'a', kind: 'video', name: 'a.mp4', duration: 10 }, b: { id: 'b', kind: 'virus' }, c: { id: 'c', kind: 'audio', name: 'c.mp3', duration: 30 } },
    items: [
      { kind: 'video', mediaId: 'a', in: -5, out: 99, effects: ['sepia', 'bw', 'hack'], transition: { type: 'fade', duration: 1 } },
      { kind: 'video', mediaId: 'missing' },
      { kind: 'title', text: 7 },
      { kind: 'credits', text: 'Thanks', transition: { type: 'boom' } },
      'nonsense',
    ],
    music: [{ mediaId: 'c', in: 5, out: 4 }, { mediaId: 'a' }],
  });
  assert.equal(p.name.length, 120);
  assert.equal(p.aspect, '16:9');
  assert.equal(p.balance, 1);
  assert.deepEqual(Object.keys(p.media), ['a', 'c']);
  assert.deepEqual(p.items.map((x) => x.kind), ['video', 'title', 'credits']);
  assert.deepEqual([p.items[0].in, p.items[0].out], [0, 10]);
  assert.deepEqual(p.items[0].effects, ['sepia']);
  assert.equal(p.items[0].transition, null); // the first clip never has one
  assert.equal(p.items[1].text, 'My movie');
  assert.equal(p.items[2].transition, null);
  assert.equal(p.music.length, 1);
  assert.deepEqual([p.music[0].in, p.music[0].out], [5, 5.5]);
  // A clean project survives a round trip unchanged.
  assert.deepEqual(core.cleanProject(JSON.parse(JSON.stringify(p))), p);
});

test('removing a file takes it off the storyboard and the music', () => {
  const p = project(core.makeItem(project(), 'p1'));
  p.items = [core.makeItem(p, 'p1'), core.makeItem(p, 'v1')];
  p.items[1].transition = { type: 'fade', duration: 1 };
  core.addMusic(p, 's1');
  core.removeMedia(p, 'p1');
  core.removeMedia(p, 's1');
  assert.deepEqual(p.items.map((x) => x.mediaId), ['v1']);
  assert.equal(p.items[0].transition, null);
  assert.equal(p.music.length, 0);
  assert.ok(!p.order.includes('p1'));
});

test('every transition, effect, style and animation has a unique id and a name', () => {
  for (const list of [core.TRANSITIONS, core.EFFECTS, core.TITLE_STYLES, core.TITLE_ANIMS, core.AUTO_STYLES]) {
    const ids = list.map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(list.every((x) => x.name && /^[A-Z]/.test(x.name)));
  }
});

// ---------- MP4 ----------

test('MP4 boxes: codec strings', () => {
  assert.equal(mp4.avcCodec(Uint8Array.of(1, 0x64, 0x00, 0x28)), 'avc1.640028');
  const hvcC = Uint8Array.of(1, 0x01, 0x60, 0, 0, 0, 0xb0, 0, 0, 0, 0, 0, 93);
  assert.equal(mp4.hevcCodec(hvcC, 'hvc1'), 'hvc1.1.6.L93.B0');
  assert.equal(mp4.vp9Codec(Uint8Array.of(1, 0, 0, 0, 0, 31, 0x82)), 'vp09.00.31.08');
  assert.equal(mp4.av1Codec(Uint8Array.of(0x81, 0x08, 0x0c)), 'av01.0.08M.08');
});

test('MP4: a muxed file starts playing straight away (index first)', async () => {
  const mux = new mp4.Muxer({ video: { codec: 'avc1.42e01e', width: 64, height: 48, description: Uint8Array.of(1, 0x42, 0xe0, 0x1e, 0xff, 0xe0, 0) } });
  for (let i = 0; i < 10; i++) mux.add('video', { data: Uint8Array.of(0, 0, 0, 1, i), timestamp: i * 33333, duration: 33333, key: i % 5 === 0 });
  const parts = mux.finish();
  const file = Buffer.concat(parts.map((p) => Buffer.from(p)));
  const types = [];
  for (let o = 0; o < file.length;) {
    types.push(file.toString('latin1', o + 4, o + 8));
    o += file.readUInt32BE(o);
  }
  assert.deepEqual(types, ['ftyp', 'moov', 'mdat']);
  const movie = await mp4.parse(async (o, n) => new Uint8Array(file.subarray(o, o + n)), file.length);
  const v = movie.tracks[0];
  assert.equal(v.codec, 'avc1.42e01e');
  assert.equal(v.sampleCount, 10);
  assert.deepEqual(Array.from(v.samples.sync), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
  assert.ok(Math.abs(v.samples.pts[9] - 0.3) < 0.001);
  assert.equal(mp4.syncBefore(v, 0.25), 5);
  assert.equal(mp4.syncBefore(v, 0.1), 0);
  assert.equal(file[file.length - 1], 9);
});

test('MP4: refuses things that aren\'t MP4 files', async () => {
  const junk = Buffer.from('<html>hello there, this is not a movie</html>');
  await assert.rejects(mp4.parse(async (o, n) => new Uint8Array(junk.subarray(o, o + n)), junk.length));
  const empty = Buffer.alloc(0);
  await assert.rejects(mp4.parse(async () => new Uint8Array(0), empty.length));
});

if (FFMPEG) {
  test('MP4: reads an H.264 + AAC file from ffmpeg and remuxes it frame for frame', async () => {
    const src = path.join(TMP, 'h264.mp4');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15', '-bf', '2', '-c:a', 'aac', '-b:a', '96k', src]);
    const out = path.join(TMP, 'h264-remux.mp4');
    const movie = await remux(src, out);
    const v = movie.tracks.find((t) => t.type === 'video');
    const a = movie.tracks.find((t) => t.type === 'audio');
    assert.match(v.codec, /^avc1\.64/);
    assert.equal(v.sampleCount, 60);
    assert.equal([v.width, v.height, v.rotation].join(), '320,240,0');
    assert.ok(Math.abs(v.samples.pts.reduce((m, x) => Math.min(m, x), 9)) < 0.001, 'edit list applied');
    assert.equal(a.codec, 'mp4a.40.2');
    assert.equal(a.sampleRate, 48000);
    assert.equal(a.channels, 1);
    const info = probe(out);
    const vs = info.streams.find((s) => s.codec_type === 'video');
    assert.equal(vs.codec_name, 'h264');
    assert.equal(info.streams.find((s) => s.codec_type === 'audio').codec_name, 'aac');
    assert.ok(Math.abs(Number(info.format.duration) - 2) < 0.1, info.format.duration);
    assert.deepEqual(frameHashes(out, 0), frameHashes(src, 0));
    execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-f', 'null', '-']);
  });

  test('MP4: reads VP9 + Opus and writes it back', async () => {
    const src = path.join(TMP, 'vp9.mp4');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=1:sample_rate=48000',
      '-c:v', 'libvpx-vp9', '-b:v', '300k', '-c:a', 'libopus', '-ac', '2', src]);
    const out = path.join(TMP, 'vp9-remux.mp4');
    const movie = await remux(src, out);
    const v = movie.tracks.find((t) => t.type === 'video');
    const a = movie.tracks.find((t) => t.type === 'audio');
    assert.match(v.codec, /^vp09\.00\.\d\d\.08$/);
    assert.equal(a.codec, 'opus');
    assert.equal(Buffer.from(a.description.subarray(0, 8)).toString('latin1'), 'OpusHead');
    assert.equal(a.description[9], 2);
    const info = probe(out);
    assert.deepEqual(info.streams.map((s) => s.codec_name).sort(), ['opus', 'vp9']);
    assert.deepEqual(frameHashes(out, 0), frameHashes(src, 0));
    execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-f', 'null', '-']);
  });

  test('MP4: reads HEVC, QuickTime .mov sound and a phone\'s rotation', async () => {
    const hevc = path.join(TMP, 'hevc.mp4');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=1', '-c:v', 'libx265', '-x265-params', 'log-level=error', '-tag:v', 'hvc1', hevc]);
    const h = (await parseFile(hevc)).tracks[0];
    assert.match(h.codec, /^hvc1\.1\.6\.L\d+(\.[0-9A-F]+)*$/);
    assert.equal(h.sampleCount, 30);

    const plain = path.join(TMP, 'plain.mp4');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30:duration=1', '-f', 'lavfi', '-i', 'sine=duration=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', plain]);
    const mov = path.join(TMP, 'phone.mov');
    ffmpeg(['-display_rotation', '-90', '-i', plain, '-c', 'copy', '-f', 'mov', mov]);
    const movie = await parseFile(mov);
    const v = movie.tracks.find((t) => t.type === 'video');
    const a = movie.tracks.find((t) => t.type === 'audio');
    const side = probe(mov).streams.find((s) => s.codec_type === 'video').side_data_list || [];
    const ffRotation = (side.find((s) => 'rotation' in s) || {}).rotation;
    assert.equal(ffRotation, -90); // ffmpeg's anticlockwise degrees
    assert.equal(v.rotation, 90); // clockwise, how a phone held upright records
    assert.equal(a.codec, 'mp4a.40.2');
    assert.ok(a.sampleCount > 0);
  });

  test('MP4: finds the index wherever it is in the file', async () => {
    const fast = path.join(TMP, 'fast.mp4');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=10:duration=1', '-c:v', 'libx264', '-movflags', '+faststart', fast]);
    assert.equal((await parseFile(fast)).tracks[0].sampleCount, 10);
    const frag = path.join(TMP, 'frag.mp4');
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=10:duration=1', '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', frag]);
    assert.equal((await parseFile(frag)).fragmented, true);
  });
} else {
  console.log('(ffmpeg not found: skipping the MP4 file tests)');
}

// ---------- the page ----------

test('every script and stylesheet carries the current version', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))\?v=(\d+)"/g)];
  assert.ok(refs.length >= 5, 'found ' + refs.length);
  for (const [, file, v] of refs) assert.equal(Number(v), core.VERSION, file);
  for (const [, file] of refs) assert.ok(fs.existsSync(path.join(ROOT, file)), file);
});

test('the page never talks to the internet', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /\sstyle="/);
  for (const f of fs.readdirSync(path.join(ROOT, 'src'))) {
    const code = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
    assert.doesNotMatch(code, /\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/, f);
  }
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log('ok   ' + t.name);
    } catch (e) {
      failed++;
      console.log('FAIL ' + t.name + '\n     ' + (e && e.stack ? e.stack.split('\n').slice(0, 12).join('\n     ') : e));
    }
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `\n${failed} of ${tests.length} failed` : `\nall ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
