/* Lifeboat Movies: the movie, the storyboard, the timeline and AutoMovie.
   No browser APIs here, so tests/unit.test.js runs this file in Node. */
(function (root) {
  'use strict';

  const core = {};
  core.VERSION = 1;
  core.NAME = 'Lifeboat Movies';
  core.FPS = 30;
  core.SAMPLE_RATE = 48000;
  core.AUDIO_BITRATE = 160000;
  core.MIN = 0.5;            // the shortest anything on the storyboard can be, in seconds
  core.MUSIC_FADE = 2;       // music fades out over the last seconds of the movie

  core.ASPECTS = {
    '16:9': { w: 16, h: 9, name: 'Wide' },
    '9:16': { w: 9, h: 16, name: 'Tall' },
    '1:1': { w: 1, h: 1, name: 'Square' },
    '4:3': { w: 4, h: 3, name: 'Old TV' },
  };

  core.QUALITIES = {
    1080: { name: 'Full HD', bitrate: 8e6, note: 'Best for TVs and computers' },
    720: { name: 'HD', bitrate: 4.5e6, note: 'Good for sharing' },
    480: { name: 'Small', bitrate: 2e6, note: 'For email and messages' },
  };

  core.FITS = {
    blur: 'Blurred edges',
    bars: 'Black bars',
    fill: 'Fill the screen',
  };

  core.TRANSITIONS = [
    ['fade', 'Fade'], ['black', 'Fade through black'], ['white', 'Fade through white'],
    ['wipe', 'Wipe'], ['slide', 'Slide'], ['push', 'Push'], ['split', 'Split'],
    ['circle', 'Circle'], ['star', 'Star'], ['heart', 'Heart'], ['keyhole', 'Keyhole'],
    ['diamond', 'Diamond'], ['eye', 'Eye'], ['checker', 'Checkerboard'], ['bars', 'Bars'],
    ['zigzag', 'Zig zag'], ['clock', 'Clock'], ['spin', 'Spin'], ['shrink', 'Shrink'],
    ['zoom', 'Zoom'], ['flip', 'Flip'], ['pixelate', 'Pixelate'], ['dissolve', 'Dissolve'],
  ].map(([id, name]) => ({ id, name }));

  core.EFFECTS = [
    { id: 'bw', name: 'Black and white', group: 'tone' },
    { id: 'sepia', name: 'Sepia', group: 'tone' },
    { id: 'oldfilm', name: 'Old film', group: 'tone' },
    { id: 'warm', name: 'Warm', group: 'tone' },
    { id: 'cool', name: 'Cool', group: 'tone' },
    { id: 'rainbow', name: 'Rainbow', group: 'tone' },
    { id: 'brighter', name: 'Brighter', group: 'light' },
    { id: 'darker', name: 'Darker', group: 'light' },
    { id: 'dreamy', name: 'Dreamy glow', group: 'glow' },
    { id: 'blur', name: 'Blur', group: 'detail' },
    { id: 'pixelate', name: 'Pixelate', group: 'detail' },
    { id: 'mirror', name: 'Mirror', group: 'mirror' },
    { id: 'upside', name: 'Upside down', group: 'upside' },
    { id: 'zoomin', name: 'Slow zoom in', group: 'zoom' },
    { id: 'zoomout', name: 'Slow zoom out', group: 'zoom' },
    { id: 'fadeinblack', name: 'Fade in from black', group: 'fadein' },
    { id: 'fadeinwhite', name: 'Fade in from white', group: 'fadein' },
    { id: 'fadeoutblack', name: 'Fade out to black', group: 'fadeout' },
    { id: 'fadeoutwhite', name: 'Fade out to white', group: 'fadeout' },
  ];

  core.TITLE_STYLES = [
    { id: 'classic', name: 'Classic' },
    { id: 'bold', name: 'Bold' },
    { id: 'clean', name: 'Clean' },
    { id: 'fun', name: 'Fun' },
    { id: 'typewriter', name: 'Typewriter' },
    { id: 'fancy', name: 'Fancy' },
    { id: 'retro', name: 'Retro game' },
  ];

  core.TITLE_ANIMS = [
    { id: 'fade', name: 'Fade' },
    { id: 'typewriter', name: 'Typewriter' },
    { id: 'fly', name: 'Fly in' },
    { id: 'zoom', name: 'Zoom' },
    { id: 'spin', name: 'Spin' },
    { id: 'drop', name: 'Drop in' },
    { id: 'none', name: 'Still' },
  ];

  core.BACKGROUNDS = ['#13233a', '#000000', '#7a1f3d', '#2d6a4f', '#e8590c', '#5b3a8e', '#f4ecd8', '#ffffff'];
  core.PLACES = { bottom: 'Bottom', middle: 'Middle', top: 'Top' };

  core.AUTO_STYLES = [
    { id: 'classic', name: 'Simple fades', note: 'Gentle fades and slow zooms on photos.' },
    { id: 'oldmovie', name: 'Old movie', note: 'Sepia, film grain and a typewriter title.' },
    { id: 'party', name: 'Party', note: 'Stars, hearts and all the fun transitions.' },
    { id: 'music', name: 'Music video', note: 'Quick cuts and flashes that keep up with a song.' },
  ];

  const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
  const TRANSITION = byId(core.TRANSITIONS);
  const EFFECT = byId(core.EFFECTS);
  const STYLE = byId(core.TITLE_STYLES);
  const ANIM = byId(core.TITLE_ANIMS);
  core.transition = (id) => TRANSITION[id] || null;
  core.effect = (id) => EFFECT[id] || null;

  // ---------- small helpers ----------

  let counter = 0;
  core.id = function () {
    let r = '';
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      for (const x of crypto.getRandomValues(new Uint32Array(2))) r += x.toString(36);
    } else {
      r = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
    return r.slice(0, 9) + (counter++).toString(36);
  };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  const str = (v, fallback, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : fallback);
  core.clamp = clamp;

  core.outputSize = function (aspect, quality) {
    const a = core.ASPECTS[aspect] || core.ASPECTS['16:9'];
    const short = Number(quality) || 720;
    const even = (n) => Math.max(2, Math.round(n / 2) * 2);
    if (a.w >= a.h) return { width: even((short * a.w) / a.h), height: even(short) };
    return { width: even(short), height: even((short * a.h) / a.w) };
  };

  // Roughly how big a saved movie will be, in bytes.
  core.estimateSize = function (seconds, quality) {
    const q = core.QUALITIES[quality] || core.QUALITIES[720];
    return Math.round(((q.bitrate + core.AUDIO_BITRATE) * seconds) / 8);
  };

  core.timecode = function (seconds, tenths) {
    const s = Math.max(0, seconds || 0);
    const whole = tenths ? Math.floor(s * 10) / 10 : Math.floor(s);
    const m = Math.floor(whole / 60);
    const rest = whole - m * 60;
    const sec = tenths ? rest.toFixed(1).padStart(4, '0') : String(Math.floor(rest)).padStart(2, '0');
    return m + ':' + sec;
  };

  core.friendlyLength = function (seconds) {
    const s = Math.round(seconds || 0);
    if (s < 60) return s + ' s';
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r ? m + ' min ' + r + ' s' : m + ' min';
  };

  core.friendlySize = function (bytes) {
    if (bytes < 1e6) return Math.max(1, Math.round(bytes / 1e3)) + ' KB';
    if (bytes < 1e9) return (bytes < 1e7 ? (bytes / 1e6).toFixed(1) : Math.round(bytes / 1e6)) + ' MB';
    return (bytes / 1e9).toFixed(1) + ' GB';
  };

  core.baseName = (name) => String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '');

  // A file name that's safe on Windows, Mac and phones.
  core.fileName = function (name, ext) {
    const clean = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    return (clean.replace(/^\.+/, '') || 'My movie') + '.' + ext;
  };

  // ---------- media ----------

  core.kindOf = function (type, name) {
    const t = String(type || '').toLowerCase();
    if (t.startsWith('video/')) return 'video';
    if (t.startsWith('image/')) return 'photo';
    if (t.startsWith('audio/')) return 'audio';
    const ext = String(name || '').toLowerCase().split('.').pop();
    if (['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'wmv', '3gp', 'mts', 'm2ts'].includes(ext)) return 'video';
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'heic', 'heif', 'jfif'].includes(ext)) return 'photo';
    if (['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'wma', 'weba'].includes(ext)) return 'audio';
    return null;
  };

  core.cleanMedia = function (m) {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string') return null;
    if (!['video', 'photo', 'audio'].includes(m.kind)) return null;
    return {
      id: m.id.slice(0, 40),
      kind: m.kind,
      name: str(m.name, 'Clip', 200),
      type: str(m.type, '', 100),
      size: num(m.size, 0),
      lastModified: num(m.lastModified, 0),
      duration: m.kind === 'photo' ? 0 : Math.max(0, num(m.duration, 0)),
      width: num(m.width, 0),
      height: num(m.height, 0),
      hasAudio: m.kind === 'photo' ? false : m.hasAudio !== false,
    };
  };

  core.newProject = function () {
    return { version: 1, name: 'My movie', aspect: '16:9', fit: 'blur', balance: 0.5, media: {}, order: [], items: [], music: [] };
  };

  core.addMedia = function (project, info) {
    const m = core.cleanMedia(info);
    if (!m) return null;
    project.media[m.id] = m;
    if (!project.order.includes(m.id)) project.order.push(m.id);
    return m;
  };

  core.removeMedia = function (project, id) {
    delete project.media[id];
    project.order = project.order.filter((x) => x !== id);
    project.items = project.items.filter((it) => it.mediaId !== id);
    project.music = project.music.filter((mu) => mu.mediaId !== id);
    if (project.items[0]) project.items[0].transition = null;
  };

  // ---------- storyboard items ----------

  core.DEFAULT = { photo: 5, title: 4, transition: 1 };

  core.makeItem = function (project, mediaId) {
    const m = project.media[mediaId];
    if (!m) return null;
    if (m.kind === 'video') {
      return { id: core.id(), kind: 'video', mediaId, in: 0, out: Math.max(core.MIN, m.duration || core.MIN), volume: 1, effects: [], transition: null, caption: null };
    }
    if (m.kind === 'photo') {
      return { id: core.id(), kind: 'photo', mediaId, duration: core.DEFAULT.photo, panzoom: true, effects: [], transition: null, caption: null };
    }
    return null;
  };

  core.makeTitle = function (o = {}) {
    return {
      id: core.id(), kind: 'title',
      duration: clamp(num(o.duration, core.DEFAULT.title), 1, 60),
      text: str(o.text, 'My movie', 300), sub: str(o.sub, '', 300),
      style: STYLE[o.style] ? o.style : 'classic', anim: ANIM[o.anim] ? o.anim : 'fade',
      bg: validColour(o.bg) || core.BACKGROUNDS[0],
      effects: [], transition: null, caption: null,
    };
  };

  core.creditsDuration = function (text) {
    const lines = String(text || '').split('\n').length;
    return clamp(Math.round((3 + lines * 1.1) * 2) / 2, 6, 40);
  };

  core.makeCredits = function (o = {}) {
    const text = str(o.text, 'Thanks for watching', 3000);
    return {
      id: core.id(), kind: 'credits',
      duration: clamp(num(o.duration, core.creditsDuration(text)), 2, 120),
      text, sub: '', style: STYLE[o.style] ? o.style : 'classic', anim: 'none',
      bg: validColour(o.bg) || '#000000',
      effects: [], transition: null, caption: null,
    };
  };

  core.makeCaption = function (o = {}) {
    return {
      text: str(o.text, '', 300), sub: str(o.sub, '', 300),
      style: STYLE[o.style] ? o.style : 'classic', anim: ANIM[o.anim] ? o.anim : 'fade',
      place: core.PLACES[o.place] ? o.place : 'bottom',
    };
  };

  function validColour(c) {
    return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : null;
  }

  core.duration = function (item) {
    if (!item) return 0;
    if (item.kind === 'video') return Math.max(core.MIN, item.out - item.in);
    return Math.max(core.MIN, item.duration || 0);
  };

  core.label = function (project, item) {
    if (!item) return '';
    if (item.kind === 'title') return item.text.split('\n')[0] || 'Title';
    if (item.kind === 'credits') return 'Credits';
    const m = project.media[item.mediaId];
    return m ? core.baseName(m.name) : 'Missing clip';
  };

  core.insertItems = function (project, index, items) {
    const at = clamp(index == null ? project.items.length : index, 0, project.items.length);
    project.items.splice(at, 0, ...items.filter(Boolean));
    if (project.items[0]) project.items[0].transition = null;
    return at;
  };

  core.moveItem = function (project, from, to) {
    const items = project.items;
    if (from < 0 || from >= items.length) return from;
    const [it] = items.splice(from, 1);
    const at = clamp(to > from ? to - 1 : to, 0, items.length);
    items.splice(at, 0, it);
    // A clip keeps the transition that leads into it; the first clip can't have one.
    if (items[0]) items[0].transition = null;
    return at;
  };

  core.removeItem = function (project, index) {
    project.items.splice(index, 1);
    if (project.items[0]) project.items[0].transition = null;
  };

  core.duplicateItem = function (project, index) {
    const it = project.items[index];
    if (!it) return -1;
    const copy = JSON.parse(JSON.stringify(it));
    copy.id = core.id();
    project.items.splice(index + 1, 0, copy);
    return index + 1;
  };

  // Split a video clip in two at a point inside it (seconds from the clip's start).
  core.splitItem = function (project, index, local) {
    const it = project.items[index];
    if (!it || it.kind !== 'video') return false;
    const d = core.duration(it);
    if (!(local >= core.MIN && local <= d - core.MIN)) return false;
    const second = JSON.parse(JSON.stringify(it));
    second.id = core.id();
    second.in = it.in + local;
    second.transition = null;
    second.caption = null;
    it.out = it.in + local;
    const fadeOut = (e) => core.effect(e) && core.effect(e).group === 'fadeout';
    const fadeIn = (e) => core.effect(e) && core.effect(e).group === 'fadein';
    it.effects = it.effects.filter((e) => !fadeOut(e));
    second.effects = second.effects.filter((e) => !fadeIn(e));
    project.items.splice(index + 1, 0, second);
    return true;
  };

  core.setTrim = function (item, inPoint, outPoint, mediaDuration) {
    if (!item || item.kind !== 'video') return;
    const end = mediaDuration > 0 ? mediaDuration : Infinity;
    const a = clamp(num(inPoint, item.in), 0, Math.max(0, end - core.MIN));
    const b = clamp(num(outPoint, item.out), Math.min(end, a + core.MIN), end);
    item.in = a;
    item.out = b;
  };

  core.setTransition = function (project, index, type, duration) {
    const it = project.items[index];
    if (!it || index === 0) return;
    if (!type || !TRANSITION[type]) { it.transition = null; return; }
    const d = clamp(num(duration, it.transition ? it.transition.duration : core.DEFAULT.transition), 0.2, 5);
    it.transition = { type, duration: Math.round(d * 10) / 10 };
  };

  core.setAllTransitions = function (project, type, duration) {
    for (let i = 1; i < project.items.length; i++) core.setTransition(project, i, type, duration);
  };

  core.hasEffect = (item, id) => !!item && item.effects.includes(id);

  core.toggleEffect = function (item, id) {
    const e = EFFECT[id];
    if (!item || !e) return false;
    if (item.effects.includes(id)) {
      item.effects = item.effects.filter((x) => x !== id);
      return false;
    }
    item.effects = item.effects.filter((x) => !(EFFECT[x] && EFFECT[x].group === e.group));
    item.effects.push(id);
    return true;
  };

  core.addMusic = function (project, mediaId) {
    const m = project.media[mediaId];
    if (!m || m.kind !== 'audio') return null;
    const mu = { id: core.id(), mediaId, in: 0, out: Math.max(core.MIN, m.duration || core.MIN), volume: 1 };
    project.music.push(mu);
    return mu;
  };

  // ---------- the timeline ----------

  // Where everything on the storyboard sits in time. A transition overlaps the end of one
  // clip with the start of the next, so it's never longer than half of either clip, and
  // that also means no more than two clips are ever on screen at once.
  core.layout = function (project) {
    const items = project.items;
    const n = items.length;
    const starts = new Array(n);
    const durs = new Array(n);
    const overlaps = new Array(n).fill(0);
    let t = 0;
    for (let i = 0; i < n; i++) {
      durs[i] = core.duration(items[i]);
      if (i > 0) {
        const tr = items[i].transition;
        if (tr && TRANSITION[tr.type]) overlaps[i] = Math.max(0, Math.min(tr.duration, durs[i - 1] / 2, durs[i] / 2));
        t -= overlaps[i];
      }
      starts[i] = t;
      t += durs[i];
    }
    return { starts, durs, overlaps, total: n ? t : 0 };
  };

  // What's on screen at time t: clip a, and during a transition clip b coming in.
  core.at = function (lay, t) {
    const n = lay.starts.length;
    if (!n) return null;
    const time = clamp(t, 0, Math.max(0, lay.total - 1e-6));
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lay.starts[mid] <= time) lo = mid; else hi = mid - 1;
    }
    const b = lo;
    if (b > 0 && lay.overlaps[b] > 0 && time < lay.starts[b] + lay.overlaps[b]) {
      const a = b - 1;
      return { a, la: time - lay.starts[a], b, lb: time - lay.starts[b], p: (time - lay.starts[b]) / lay.overlaps[b] };
    }
    return { a: b, la: time - lay.starts[b], b: null, lb: 0, p: 0 };
  };

  // How loud a clip's own sound is at a moment inside it: it fades across transitions.
  core.clipFade = function (lay, i, local) {
    const d = lay.durs[i];
    const fin = lay.overlaps[i] || 0;
    const fout = lay.overlaps[i + 1] || 0;
    let g = 1;
    if (fin > 0 && local < fin) g = Math.min(g, Math.max(0, local / fin));
    if (fout > 0 && local > d - fout) g = Math.min(g, Math.max(0, (d - local) / fout));
    return g;
  };

  core.gains = function (balance) {
    const b = clamp(num(balance, 0.5), 0, 1);
    return { video: Math.min(1, 2 * (1 - b)), music: Math.min(1, 2 * b) };
  };

  // Songs play one after another from the start of the movie, and stop when it ends.
  core.musicLayout = function (project, total) {
    const out = [];
    let t = 0;
    for (const mu of project.music) {
      if (t >= total) break;
      const len = Math.max(0, mu.out - mu.in);
      if (len <= 0) continue;
      out.push({ music: mu, start: t, in: mu.in, end: Math.min(t + len, total) });
      t += len;
    }
    return out;
  };

  core.musicFade = function (total, t) {
    const left = total - t;
    return left < core.MUSIC_FADE ? clamp(left / core.MUSIC_FADE, 0, 1) : 1;
  };

  // Where the clip at index i starts and ends being the only thing on screen, for selecting it.
  core.showTime = function (lay, i) {
    if (!lay.starts.length || i < 0 || i >= lay.starts.length) return 0;
    return lay.starts[i] + Math.min(lay.overlaps[i] || 0, lay.durs[i] / 2);
  };

  // ---------- AutoMovie ----------

  const SEASONS = ['Winter', 'Winter', 'Spring', 'Spring', 'Spring', 'Summer', 'Summer', 'Summer', 'Autumn', 'Autumn', 'Autumn', 'Winter'];

  // A title from when the photos and videos were taken (or saved): "Summer 2026", "2026", "2025 to 2026".
  core.suggestTitle = function (times) {
    const ts = (times || []).filter((x) => typeof x === 'number' && x > 0).sort((a, b) => a - b);
    if (!ts.length) return 'My movie';
    const first = new Date(ts[0]);
    const last = new Date(ts[ts.length - 1]);
    const mid = new Date(ts[Math.floor(ts.length / 2)]);
    const days = (ts[ts.length - 1] - ts[0]) / 864e5;
    if (days <= 92) {
      const season = SEASONS[mid.getMonth()];
      // A winter that starts in December is named after that year.
      const year = season === 'Winter' && first.getMonth() === 11 ? first.getFullYear() : mid.getFullYear();
      return season + ' ' + year;
    }
    if (first.getFullYear() === last.getFullYear()) return String(first.getFullYear());
    return first.getFullYear() + ' to ' + last.getFullYear();
  };

  core.DEFAULT_CREDITS = 'Thanks for watching\n\nMade with\nLifeboat Movies';

  const PARTY = ['star', 'heart', 'circle', 'wipe', 'checker', 'spin', 'diamond', 'zigzag', 'clock', 'keyhole', 'slide', 'bars', 'eye', 'push'];

  const AUTO = {
    classic: { photo: 5, maxVideo: 20, cut: 15, tr: () => 'fade', trLen: 1, effects: [], title: { style: 'classic', anim: 'fade', bg: '#13233a' }, credits: { style: 'classic', bg: '#000000' } },
    oldmovie: { photo: 4.5, maxVideo: 20, cut: 15, tr: () => 'black', trLen: 0.8, effects: ['oldfilm'], title: { style: 'typewriter', anim: 'typewriter', bg: '#1d1a16' }, credits: { style: 'typewriter', bg: '#1d1a16' } },
    party: { photo: 4, maxVideo: 15, cut: 12, tr: (i) => PARTY[(i - 1) % PARTY.length], trLen: 1, effects: [], title: { style: 'fun', anim: 'drop', bg: '#5b3a8e' }, credits: { style: 'fun', bg: '#5b3a8e' } },
    music: { photo: 2.5, maxVideo: 8, cut: 6, tr: (i) => (i % 4 === 0 ? 'white' : null), trLen: 0.4, effects: [], title: { style: 'bold', anim: 'zoom', bg: '#000000' }, credits: { style: 'bold', bg: '#000000' } },
  };

  // Put every photo and video on the storyboard, oldest first, with a title, transitions,
  // credits and the songs. Photo lengths stretch or shrink (within limits) to fit the music.
  core.autoMovie = function (project, opts = {}) {
    const s = AUTO[opts.style] || AUTO.classic;
    const media = project.order.map((id) => project.media[id]).filter(Boolean);
    const visuals = media.filter((m) => m.kind === 'video' || m.kind === 'photo')
      .sort((a, b) => (a.lastModified || 0) - (b.lastModified || 0) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    const songs = media.filter((m) => m.kind === 'audio');
    if (!visuals.length) return false;

    const items = [];
    const title = core.makeTitle({ text: opts.title || core.suggestTitle(visuals.map((m) => m.lastModified)), sub: opts.sub || '', ...s.title });
    title.effects = s.effects.slice();
    items.push(title);
    for (const m of visuals) {
      const it = core.makeItem(project, m.id);
      if (it.kind === 'video' && m.duration > s.maxVideo) {
        // Long videos: keep a stretch from the middle. People can change it after.
        const mid = m.duration / 2;
        it.in = Math.max(0, mid - s.cut / 2);
        it.out = Math.min(m.duration, it.in + s.cut);
      }
      if (it.kind === 'photo') it.duration = s.photo;
      it.effects = s.effects.slice();
      items.push(it);
    }
    const credits = core.makeCredits({ text: opts.credits != null ? opts.credits : core.DEFAULT_CREDITS, ...s.credits });
    credits.effects = s.effects.slice();
    items.push(credits);
    for (let i = 1; i < items.length; i++) {
      const type = s.tr(i);
      items[i].transition = type ? { type, duration: s.trLen } : null;
    }

    const next = { ...project, items, music: [] };
    for (const m of songs) core.addMusic(next, m.id);

    // Fit the photos to the music.
    const songLength = next.music.reduce((sum, mu) => sum + (mu.out - mu.in), 0);
    const photos = items.filter((it) => it.kind === 'photo');
    if (songLength > 0 && photos.length) {
      const fixed = core.layout(next).total - photos.reduce((sum, p) => sum + p.duration, 0);
      const each = (songLength - fixed) / photos.length;
      const d = Math.round(clamp(each, s.photo * 0.6, s.photo * 1.8) * 10) / 10;
      for (const p of photos) p.duration = d;
    }

    project.items = next.items;
    project.music = next.music;
    return true;
  };

  // ---------- saving and loading ----------

  function cleanEffects(list) {
    const out = [];
    for (const id of Array.isArray(list) ? list : []) {
      const e = EFFECT[id];
      if (!e || out.some((x) => EFFECT[x].group === e.group)) continue;
      out.push(id);
    }
    return out;
  }

  function cleanItem(it, media) {
    if (!it || typeof it !== 'object') return null;
    const base = {
      id: str(it.id, '', 40) || core.id(),
      effects: cleanEffects(it.effects),
      transition: it.transition && TRANSITION[it.transition.type]
        ? { type: it.transition.type, duration: clamp(num(it.transition.duration, 1), 0.2, 5) } : null,
      caption: it.caption && typeof it.caption === 'object' && typeof it.caption.text === 'string' ? core.makeCaption(it.caption) : null,
    };
    if (it.kind === 'video') {
      const m = media[it.mediaId];
      if (!m || m.kind !== 'video') return null;
      const end = m.duration > 0 ? m.duration : Infinity;
      const a = clamp(num(it.in, 0), 0, end);
      const b = clamp(num(it.out, end), a + core.MIN, Math.max(a + core.MIN, end));
      return { ...base, kind: 'video', mediaId: it.mediaId, in: a, out: b, volume: clamp(num(it.volume, 1), 0, 2) };
    }
    if (it.kind === 'photo') {
      const m = media[it.mediaId];
      if (!m || m.kind !== 'photo') return null;
      return { ...base, kind: 'photo', mediaId: it.mediaId, duration: clamp(num(it.duration, 5), core.MIN, 600), panzoom: it.panzoom !== false };
    }
    if (it.kind === 'title' || it.kind === 'credits') {
      const made = it.kind === 'title' ? core.makeTitle(it) : core.makeCredits(it);
      return { ...made, ...base, caption: null };
    }
    return null;
  }

  // Take anything (an old save, a damaged one) and give back a project that's safe to use.
  core.cleanProject = function (raw) {
    const p = core.newProject();
    if (!raw || typeof raw !== 'object') return p;
    p.name = str(raw.name, p.name, 120).trim() || p.name;
    p.aspect = core.ASPECTS[raw.aspect] ? raw.aspect : p.aspect;
    p.fit = core.FITS[raw.fit] ? raw.fit : p.fit;
    p.balance = clamp(num(raw.balance, 0.5), 0, 1);
    for (const m of Object.values(raw.media && typeof raw.media === 'object' ? raw.media : {})) {
      const c = core.cleanMedia(m);
      if (c) p.media[c.id] = c;
    }
    const order = Array.isArray(raw.order) ? raw.order.filter((id) => p.media[id]) : [];
    p.order = [...new Set([...order, ...Object.keys(p.media)])];
    p.items = (Array.isArray(raw.items) ? raw.items : []).map((it) => cleanItem(it, p.media)).filter(Boolean);
    if (p.items[0]) p.items[0].transition = null;
    p.music = (Array.isArray(raw.music) ? raw.music : []).map((mu) => {
      const m = mu && p.media[mu.mediaId];
      if (!m || m.kind !== 'audio') return null;
      const end = m.duration > 0 ? m.duration : Infinity;
      const a = clamp(num(mu.in, 0), 0, end);
      return { id: str(mu.id, '', 40) || core.id(), mediaId: mu.mediaId, in: a, out: clamp(num(mu.out, end), a + core.MIN, Math.max(a + core.MIN, end)), volume: clamp(num(mu.volume, 1), 0, 2) };
    }).filter(Boolean);
    return p;
  };

  if (typeof module === 'object' && module.exports) module.exports = core;
  else root.LM = Object.assign(root.LM || {}, { core });
})(typeof globalThis !== 'undefined' ? globalThis : this);
