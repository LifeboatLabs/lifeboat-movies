/* Lifeboat Movies: your photos, videos and music. Reads them, makes thumbnails, and decodes
   frames and sound for saving the movie. Everything stays on this computer. */
(function (root) {
  'use strict';

  const { core, mp4 } = root.LM;
  const media = {};

  class Friendly extends Error {
    constructor(message) {
      super(message);
      this.friendly = true;
    }
  }
  media.Friendly = Friendly;

  function once(el, ok, bad, ms) {
    return new Promise((resolve, reject) => {
      let timer = 0;
      const done = (fn, v) => {
        clearTimeout(timer);
        el.removeEventListener(ok, onOk);
        if (bad) el.removeEventListener(bad, onBad);
        fn(v);
      };
      const onOk = () => done(resolve, true);
      const onBad = () => done(reject, new Error(bad));
      el.addEventListener(ok, onOk);
      if (bad) el.addEventListener(bad, onBad);
      if (ms) timer = setTimeout(() => done(reject, new Error('timeout')), ms);
    });
  }

  function canvasBlob(canvas, type, quality) {
    if (canvas.convertToBlob) return canvas.convertToBlob({ type, quality });
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  }

  // A small JPEG of a picture, 320 pixels wide at most.
  async function thumbOf(img, w, h) {
    const s = Math.min(1, 320 / Math.max(1, w), 200 / Math.max(1, h));
    const tw = Math.max(1, Math.round(w * s));
    const th = Math.max(1, Math.round(h * s));
    const c = root.LM.draw.makeCanvas(tw, th);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, tw, th);
    return canvasBlob(c, 'image/jpeg', 0.82);
  }

  const isMp4ish = (file) => /\.(mp4|m4v|mov|3gp|m4a)$/i.test(file.name || '') || /mp4|quicktime|3gpp|m4a/.test(file.type || '');

  class Library {
    constructor() {
      this.files = new Map(); // id: Blob
      this.urls = new Map(); // id: object URL
      this.thumbs = new Map(); // id: {blob, url}
      this.bitmaps = new Map(); // id: Promise of ImageBitmap (recently used last)
      this.movies = new Map(); // id: Promise of the parsed MP4, or null
      this.images = new Map(); // id: HTMLImageElement of the thumbnail, for quick previews
    }

    has(id) { return this.files.has(id); }
    file(id) { return this.files.get(id) || null; }

    url(id) {
      if (!this.urls.has(id) && this.files.has(id)) this.urls.set(id, URL.createObjectURL(this.files.get(id)));
      return this.urls.get(id) || null;
    }

    thumbUrl(id) {
      const t = this.thumbs.get(id);
      return t ? t.url : null;
    }

    thumbImage(id) {
      if (this.images.has(id)) {
        const img = this.images.get(id);
        return img.complete && img.naturalWidth ? img : null;
      }
      const url = this.thumbUrl(id);
      if (!url) return null;
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      this.images.set(id, img);
      return null;
    }

    attach(id, blob, thumbBlob) {
      this.files.set(id, blob);
      if (thumbBlob) this.thumbs.set(id, { blob: thumbBlob, url: URL.createObjectURL(thumbBlob) });
    }

    remove(id) {
      for (const map of [this.urls]) if (map.has(id)) URL.revokeObjectURL(map.get(id));
      const t = this.thumbs.get(id);
      if (t) URL.revokeObjectURL(t.url);
      const b = this.bitmaps.get(id);
      if (b) b.then((x) => x && x.close && x.close(), () => {});
      for (const map of [this.files, this.urls, this.thumbs, this.bitmaps, this.movies, this.images]) map.delete(id);
    }

    clear() {
      for (const id of [...this.files.keys()]) this.remove(id);
    }

    // Look at a file and work out what it is. Gives back {info, thumb} or throws a Friendly error.
    async probe(file, id) {
      const kind = core.kindOf(file.type, file.name);
      const base = { id: id || core.id(), kind, name: file.name || 'Clip', type: file.type || '', size: file.size || 0, lastModified: file.lastModified || 0 };
      if (!kind) throw new Friendly(file.name + ' isn\'t a photo, video or song, so it was left out.');
      if (kind === 'photo') return this.probePhoto(file, base);
      if (kind === 'video') return this.probeVideo(file, base);
      return this.probeAudio(file, base);
    }

    async probePhoto(file, base) {
      let bmp;
      try {
        bmp = await createImageBitmap(file);
      } catch (e) {
        if (/heic|heif/i.test(file.name + file.type)) {
          throw new Friendly(file.name + ' is an iPhone HEIC photo, which this browser can\'t open. On the iPhone, go to Settings, Photos, and under "Transfer to Mac or PC" choose Automatic; or send it to yourself as a JPEG.');
        }
        throw new Friendly(file.name + ' couldn\'t be opened as a photo.');
      }
      const info = { ...base, width: bmp.width, height: bmp.height, duration: 0, hasAudio: false };
      const thumb = await thumbOf(bmp, bmp.width, bmp.height);
      bmp.close();
      return { info, thumb };
    }

    async probeVideo(file, base) {
      const url = URL.createObjectURL(file);
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.playsInline = true;
      try {
        v.src = url;
        try {
          await once(v, 'loadedmetadata', 'error', 30000);
        } catch (e) {
          throw new Friendly(file.name + ' can\'t be played in this browser. Phones sometimes record in HEVC, which needs Chrome or Edge on a computer that supports it. You could also save the video again as an MP4 (H.264).');
        }
        let duration = v.duration;
        if (!Number.isFinite(duration)) {
          // Some WebM files don't say how long they are until you look at the end.
          v.currentTime = 1e9;
          await once(v, 'seeked', 'error', 15000).catch(() => null);
          duration = v.duration;
          v.currentTime = 0;
        }
        if (!Number.isFinite(duration) || duration <= 0) throw new Friendly(file.name + ' seems to be empty.');
        if (!v.videoWidth) throw new Friendly(file.name + ' has no picture. To use it as music, choose Add music.');
        v.currentTime = Math.min(1, duration * 0.2);
        await once(v, 'seeked', 'error', 15000).catch(() => null);
        if (v.readyState < 2) await once(v, 'loadeddata', 'error', 8000).catch(() => null);
        const thumb = await thumbOf(v, v.videoWidth, v.videoHeight);
        let hasAudio = true;
        if (isMp4ish(file)) {
          const movie = await this.parse(file).catch(() => null);
          if (movie) hasAudio = movie.tracks.some((t) => t.type === 'audio');
        } else if (v.audioTracks) {
          hasAudio = v.audioTracks.length > 0;
        }
        return { info: { ...base, duration, width: v.videoWidth, height: v.videoHeight, hasAudio }, thumb };
      } finally {
        v.removeAttribute('src');
        v.load();
        URL.revokeObjectURL(url);
      }
    }

    async probeAudio(file, base) {
      const url = URL.createObjectURL(file);
      const a = document.createElement('audio');
      a.preload = 'metadata';
      try {
        a.src = url;
        try {
          await once(a, 'loadedmetadata', 'error', 20000);
        } catch (e) {
          throw new Friendly(file.name + ' can\'t be played in this browser. MP3, M4A and WAV files work best.');
        }
        let duration = a.duration;
        if (!Number.isFinite(duration)) {
          a.currentTime = 1e9;
          await once(a, 'seeked', 'error', 15000).catch(() => null);
          duration = a.duration;
        }
        if (!Number.isFinite(duration) || duration <= 0) throw new Friendly(file.name + ' seems to be empty.');
        return { info: { ...base, duration, width: 0, height: 0, hasAudio: true }, thumb: null };
      } finally {
        a.removeAttribute('src');
        a.load();
        URL.revokeObjectURL(url);
      }
    }

    parse(file) {
      const read = async (o, n) => new Uint8Array(await file.slice(o, o + n).arrayBuffer());
      return mp4.parse(read, file.size);
    }

    // The parsed MP4 for a video (or null if it isn't one we can read).
    movie(id) {
      if (!this.movies.has(id)) {
        const f = this.files.get(id);
        this.movies.set(id, f && isMp4ish(f) ? this.parse(f).catch(() => null) : Promise.resolve(null));
      }
      return this.movies.get(id);
    }

    // A photo, decoded and no bigger than it needs to be. Keeps the last few.
    bitmap(id, maxSide = 2048) {
      if (this.bitmaps.has(id)) {
        const p = this.bitmaps.get(id);
        this.bitmaps.delete(id);
        this.bitmaps.set(id, p);
        return p;
      }
      const file = this.files.get(id);
      if (!file) return Promise.resolve(null);
      const p = (async () => {
        const full = await createImageBitmap(file);
        const s = Math.min(1, maxSide / Math.max(full.width, full.height));
        if (s >= 1) return full;
        try {
          const small = await createImageBitmap(full, { resizeWidth: Math.round(full.width * s), resizeHeight: Math.round(full.height * s), resizeQuality: 'high' });
          full.close();
          return small;
        } catch (e) {
          return full;
        }
      })();
      p.catch(() => this.bitmaps.delete(id));
      this.bitmaps.set(id, p);
      while (this.bitmaps.size > 10) {
        const [oldId, old] = this.bitmaps.entries().next().value;
        this.bitmaps.delete(oldId);
        old.then((b) => b && b.close && b.close(), () => {});
      }
      return p;
    }
  }
  media.Library = Library;

  // ---------- frames for saving ----------

  // Decodes a video with WebCodecs, frame by frame, in order.
  class Decoded {
    static async open(file, track) {
      if (typeof VideoDecoder === 'undefined' || !track || !track.codec || !track.samples) return null;
      const config = { codec: track.codec, codedWidth: track.width, codedHeight: track.height, hardwareAcceleration: 'no-preference' };
      if (track.description) config.description = track.description;
      try {
        const s = await VideoDecoder.isConfigSupported(config);
        if (!s.supported) return null;
      } catch (e) {
        return null;
      }
      return new Decoded(file, track, config);
    }

    constructor(file, track, config) {
      this.file = file;
      this.track = track;
      this.s = track.samples;
      this.n = track.sampleCount;
      this.config = config;
      this.rotation = track.rotation || 0;
      this.frames = [];
      this.next = 0;
      this.flushed = false;
      this.error = null;
      this.waiters = [];
      this.cache = null;
      this.last = -Infinity;
      this.decoder = new VideoDecoder({
        output: (f) => {
          this.frames.push(f);
          if (this.frames.length > 1 && this.frames[this.frames.length - 2].timestamp > f.timestamp) this.frames.sort((a, b) => a.timestamp - b.timestamp);
          this.wake();
        },
        error: (e) => {
          this.error = e;
          this.wake();
        },
      });
      this.decoder.addEventListener('dequeue', () => this.wake());
      this.decoder.configure(config);
    }

    wake() {
      const w = this.waiters;
      this.waiters = [];
      for (const f of w) f();
    }

    wait() {
      return new Promise((r) => {
        this.waiters.push(r);
        setTimeout(r, 100);
      });
    }

    async read(i) {
      const o = this.s.offset[i];
      const len = this.s.size[i];
      const c = this.cache;
      if (!c || o < c.start || o + len > c.end) {
        const end = Math.min(this.file.size, o + Math.max(len, 4 << 20));
        this.cache = { start: o, end, data: new Uint8Array(await this.file.slice(o, end).arrayBuffer()) };
      }
      return this.cache.data.subarray(o - this.cache.start, o - this.cache.start + len);
    }

    restart(time) {
      for (const f of this.frames) f.close();
      this.frames = [];
      if (this.decoder.state !== 'closed') {
        this.decoder.reset();
        this.decoder.configure(this.config);
      }
      this.flushed = false;
      this.next = mp4.syncBefore(this.track, time);
    }

    // The frame on screen at `time` seconds into the video. It stays valid until the next call.
    async frameAt(time) {
      const us = time * 1e6 + 500;
      const behind = time < this.last - 1e-6;
      const lastFed = this.next - 1;
      // Jump ahead when the frame we want is past the next keyframe we haven't decoded yet.
      const sync = mp4.syncBefore(this.track, time);
      if (this.last === -Infinity || behind || (sync > lastFed + 1 && this.s.pts[sync] > (this.frames.length ? this.frames[this.frames.length - 1].timestamp / 1e6 : -1))) this.restart(time);
      this.last = time;
      for (let guard = 0; guard < 100000; guard++) {
        if (this.error) throw this.error;
        while (this.frames.length > 1 && this.frames[1].timestamp <= us) this.frames.shift().close();
        const ahead = this.frames.length && this.frames[this.frames.length - 1].timestamp > us;
        if (ahead) break;
        if (this.next < this.n) {
          while (this.next < this.n && this.decoder.decodeQueueSize < 4 && this.frames.length < 4) {
            const i = this.next++;
            const data = await this.read(i);
            this.decoder.decode(new EncodedVideoChunk({ type: this.s.sync[i] ? 'key' : 'delta', timestamp: Math.round(this.s.pts[i] * 1e6), duration: Math.round(this.s.duration[i] * 1e6), data }));
          }
          await this.wait();
        } else if (!this.flushed) {
          await this.decoder.flush();
          this.flushed = true;
        } else {
          break;
        }
      }
      let pick = null;
      for (const f of this.frames) if (f.timestamp <= us) pick = f;
      return pick || this.frames[0] || null;
    }

    close() {
      for (const f of this.frames) f.close();
      this.frames = [];
      if (this.decoder.state !== 'closed') this.decoder.close();
    }
  }

  // The slow way, for files WebCodecs can't read: seek a hidden video to each frame.
  class Seeked {
    static async open(url) {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.playsInline = true;
      v.src = url;
      await once(v, 'loadeddata', 'error', 30000);
      return new Seeked(v);
    }

    constructor(v) {
      this.v = v;
      this.rotation = 0;
    }

    async frameAt(time) {
      const v = this.v;
      const t = Math.min(Math.max(0, time), Math.max(0, v.duration - 0.001));
      if (Math.abs(v.currentTime - t) > 0.0005) {
        v.currentTime = t;
        await once(v, 'seeked', 'error', 10000);
      }
      return v;
    }

    close() {
      this.v.removeAttribute('src');
      this.v.load();
    }
  }

  media.openVideo = async function (lib, id) {
    const file = lib.file(id);
    if (!file) throw new Friendly('A video is missing. Add it again from your computer.');
    const movie = await lib.movie(id);
    const track = movie && !movie.fragmented && movie.tracks.find((t) => t.type === 'video');
    const decoded = track ? await Decoded.open(file, track) : null;
    if (decoded) return decoded;
    return Seeked.open(lib.url(id));
  };

  // ---------- sound for saving ----------

  // Decode the sound of a file between two times. Gives {buffer, start} (start is the time
  // in the file where the buffer begins), or null if it has no sound we can read.
  media.decodeSound = async function (lib, id, from, to, ctx) {
    const file = lib.file(id);
    if (!file) return null;
    const movie = await lib.movie(id);
    const track = movie && !movie.fragmented && movie.tracks.find((t) => t.type === 'audio' && t.codec && t.samples);
    if (track && typeof AudioDecoder !== 'undefined') {
      const out = await decodeTrack(file, track, from, to, ctx).catch(() => null);
      if (out) return out;
    }
    if (file.size > 700e6) return null; // too big to decode in one go
    try {
      const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
      return { buffer, start: 0 };
    } catch (e) {
      return null;
    }
  };

  async function decodeTrack(file, track, from, to, ctx) {
    const config = { codec: track.codec, sampleRate: track.sampleRate, numberOfChannels: track.channels };
    if (track.description) config.description = track.description;
    const support = await AudioDecoder.isConfigSupported(config);
    if (!support.supported) return null;
    const s = track.samples;
    const pieces = [];
    let error = null;
    const decoder = new AudioDecoder({
      output: (data) => {
        try {
          const n = data.numberOfFrames;
          const chans = [];
          for (let c = 0; c < data.numberOfChannels; c++) {
            const plane = new Float32Array(n);
            data.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
            chans.push(plane);
          }
          pieces.push({ t: data.timestamp / 1e6, rate: data.sampleRate, chans });
        } catch (e) {
          error = e;
        }
        data.close();
      },
      error: (e) => { error = e; },
    });
    decoder.configure(config);
    let start = -1;
    for (let i = 0; i < track.sampleCount; i++) {
      if (s.pts[i] + s.duration[i] < from - 0.2) continue;
      if (s.pts[i] > to + 0.2) break;
      if (start < 0) start = i;
      const data = new Uint8Array(await file.slice(s.offset[i], s.offset[i] + s.size[i]).arrayBuffer());
      decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(s.pts[i] * 1e6), duration: Math.round(s.duration[i] * 1e6), data }));
      if (decoder.decodeQueueSize > 50) await new Promise((r) => setTimeout(r, 0));
      if (error) break;
    }
    await decoder.flush();
    decoder.close();
    if (error || !pieces.length) return null;
    const rate = pieces[0].rate;
    const channels = Math.max(...pieces.map((p) => p.chans.length));
    const length = pieces.reduce((n, p) => n + p.chans[0].length, 0);
    const buffer = ctx.createBuffer(channels, length, rate);
    for (let c = 0; c < channels; c++) {
      const dest = buffer.getChannelData(c);
      let o = 0;
      for (const p of pieces) {
        dest.set(p.chans[Math.min(c, p.chans.length - 1)], o);
        o += p.chans[0].length;
      }
    }
    return { buffer, start: pieces[0].t };
  }

  root.LM = Object.assign(root.LM || {}, { media });
})(typeof globalThis !== 'undefined' ? globalThis : this);
