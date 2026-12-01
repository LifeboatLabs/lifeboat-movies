/* Lifeboat Movies: saves the movie as an MP4. Draws every frame, mixes the sound, encodes both
   with the browser's own video encoder (WebCodecs) and writes the file. Nothing is uploaded. */
(function (root) {
  'use strict';

  const { core, mp4, draw, media } = root.LM;
  const Friendly = media.Friendly;
  const save = {};

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function checkStop(signal) {
    if (signal && signal.aborted) throw new DOMException('Stopped', 'AbortError');
  }

  // The first video codec this browser can encode at this size: H.264 plays everywhere.
  async function pickVideo(width, height, bitrate) {
    if (typeof VideoEncoder === 'undefined') return null;
    const candidates = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.640033', 'vp09.00.40.08'];
    for (const codec of candidates) {
      const config = { codec, width, height, bitrate, framerate: core.FPS, latencyMode: 'quality', hardwareAcceleration: 'no-preference' };
      if (codec.startsWith('avc1')) config.avc = { format: 'avc' };
      try {
        const s = await VideoEncoder.isConfigSupported(config);
        if (s.supported) return config;
      } catch (e) { /* try the next one */ }
    }
    return null;
  }

  // AAC plays everywhere; Opus is the fallback where the browser has no AAC encoder (Linux).
  async function pickAudio() {
    if (typeof AudioEncoder === 'undefined') return null;
    for (const codec of ['mp4a.40.2', 'opus']) {
      const config = { codec, sampleRate: core.SAMPLE_RATE, numberOfChannels: 2, bitrate: core.AUDIO_BITRATE };
      try {
        const s = await AudioEncoder.isConfigSupported(config);
        if (s.supported) return config;
      } catch (e) { /* try the next one */ }
    }
    return null;
  }

  save.canSave = async function () {
    return !!(await pickVideo(1280, 720, 4e6));
  };

  // ---------- sound ----------

  // Mix every clip's sound and the music into one track, the same way the preview plays it.
  save.mix = async function (project, lib, lay, onStep, signal) {
    const total = lay.total;
    if (total <= 0) return null;
    const rate = core.SAMPLE_RATE;
    const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(total * rate)), rate);
    const gains = core.gains(project.balance);
    const cache = new Map();
    let any = false;
    const sound = async (id, from, to) => {
      const key = id + ':' + (project.media[id].kind === 'audio' ? 'all' : from + '-' + to);
      if (!cache.has(key)) cache.set(key, await media.decodeSound(lib, id, from, to, ctx));
      return cache.get(key);
    };

    const items = project.items;
    for (let i = 0; i < items.length; i++) {
      checkStop(signal);
      const it = items[i];
      const m = it.kind === 'video' && project.media[it.mediaId];
      if (!m || !m.hasAudio || it.volume <= 0 || gains.video <= 0) continue;
      const dec = await sound(it.mediaId, it.in, it.out);
      if (onStep) onStep();
      if (!dec) continue;
      const start = lay.starts[i];
      const d = lay.durs[i];
      const fin = lay.overlaps[i] || 0;
      const fout = lay.overlaps[i + 1] || 0;
      const level = Math.min(2, it.volume * gains.video);
      const src = ctx.createBufferSource();
      src.buffer = dec.buffer;
      const g = ctx.createGain();
      g.gain.setValueAtTime(fin > 0 ? 0 : level, start);
      if (fin > 0) g.gain.linearRampToValueAtTime(level, start + fin);
      if (fout > 0) {
        g.gain.setValueAtTime(level, start + d - fout);
        g.gain.linearRampToValueAtTime(0, start + d);
      }
      src.connect(g).connect(ctx.destination);
      const offset = it.in - dec.start;
      if (offset >= 0) src.start(start, offset, d);
      else src.start(start - offset, 0, Math.max(0, d + offset));
      any = true;
    }

    for (const seg of core.musicLayout(project, total)) {
      checkStop(signal);
      const mu = seg.music;
      if (gains.music <= 0 || mu.volume <= 0) continue;
      const dec = await sound(mu.mediaId, 0, Infinity);
      if (onStep) onStep();
      if (!dec) continue;
      const level = Math.min(2, mu.volume * gains.music);
      const src = ctx.createBufferSource();
      src.buffer = dec.buffer;
      const g = ctx.createGain();
      g.gain.setValueAtTime(level, seg.start);
      const fadeFrom = total - core.MUSIC_FADE;
      if (seg.end > fadeFrom) {
        g.gain.setValueAtTime(level * core.musicFade(total, Math.max(seg.start, fadeFrom)), Math.max(seg.start, fadeFrom));
        g.gain.linearRampToValueAtTime(0, total);
      }
      src.connect(g).connect(ctx.destination);
      src.start(seg.start, Math.max(0, seg.in - dec.start), seg.end - seg.start);
      any = true;
    }
    if (!any) return null;
    return ctx.startRendering();
  };

  // ---------- pictures ----------

  // Gives the compositor each clip's picture at the right moment.
  class Frames {
    constructor(project, lib) {
      this.project = project;
      this.lib = lib;
      this.readers = new Map(); // item id: video reader
      this.frames = new Map(); // item id: {img, w, h, rot}
      this.photos = new Map(); // media id: ImageBitmap
    }

    async prepare(lay, t) {
      const at = core.at(lay, t);
      if (!at) return;
      const items = this.project.items;
      const now = [[at.a, at.la], ...(at.b != null ? [[at.b, at.lb]] : [])];
      // Close readers for clips that have finished.
      for (const [id, r] of this.readers) {
        const i = items.findIndex((x) => x.id === id);
        if (i < at.a) {
          r.close();
          this.readers.delete(id);
          this.frames.delete(id);
        }
      }
      for (const [i, local] of now) {
        const it = items[i];
        if (it.kind === 'video') {
          let r = this.readers.get(it.id);
          if (!r) {
            r = await media.openVideo(this.lib, it.mediaId);
            this.readers.set(it.id, r);
          }
          const f = await r.frameAt(it.in + local);
          if (f) {
            const isFrame = typeof VideoFrame !== 'undefined' && f instanceof VideoFrame;
            this.frames.set(it.id, { img: f, w: isFrame ? f.displayWidth : f.videoWidth, h: isFrame ? f.displayHeight : f.videoHeight, rot: r.rotation || 0 });
          } else {
            this.frames.set(it.id, null);
          }
        } else if (it.kind === 'photo' && !this.photos.has(it.mediaId)) {
          const bmp = await this.lib.bitmap(it.mediaId);
          if (!bmp) throw new Friendly('A photo is missing. Add it again from your computer.');
          this.photos.set(it.mediaId, bmp);
        }
      }
      // Get the next photo ready while this one is showing.
      const next = items[(at.b != null ? at.b : at.a) + 1];
      if (next && next.kind === 'photo') this.lib.bitmap(next.mediaId);
      // Keep only the photos on screen now.
      const keep = new Set(now.map(([i]) => items[i].mediaId));
      for (const id of this.photos.keys()) if (!keep.has(id)) this.photos.delete(id);
    }

    frame(item) {
      if (item.kind === 'video') return this.frames.get(item.id) || null;
      const bmp = this.photos.get(item.mediaId);
      return bmp ? { img: bmp, w: bmp.width, h: bmp.height, rot: 0 } : null;
    }

    close() {
      for (const r of this.readers.values()) r.close();
      this.readers.clear();
      this.frames.clear();
      this.photos.clear();
    }
  }

  // ---------- the whole movie ----------

  // opts: {quality, signal, onProgress(fraction, canvas)}. Gives back {blob, ...} for download.
  save.movie = async function (project, lib, opts = {}) {
    const signal = opts.signal;
    const lay = core.layout(project);
    if (lay.total <= 0) throw new Friendly('Put some clips on the storyboard first.');
    const { width, height } = core.outputSize(project.aspect, opts.quality);
    const q = core.QUALITIES[opts.quality] || core.QUALITIES[720];
    const vcfg = await pickVideo(width, height, q.bitrate);
    if (!vcfg) throw new Friendly('This browser can\'t make video files. Please use a recent Chrome, Edge or Firefox on a computer.');
    for (const it of project.items) {
      if ((it.kind === 'video' || it.kind === 'photo') && !lib.has(it.mediaId)) throw new Friendly('"' + core.label(project, it) + '" is missing. Add the file again from your computer, then save.');
    }
    if (typeof document !== 'undefined' && document.fonts) await draw.loadFonts(document.fonts);

    const frames = Math.max(1, Math.round(lay.total * core.FPS));
    const mediaSteps = project.items.filter((x) => x.kind === 'video').length + project.music.length;
    let soundDone = 0;
    const report = (f, canvas) => opts.onProgress && opts.onProgress(Math.min(1, f), canvas);

    // Sound first: it's quick, and it means a problem with a song shows up straight away.
    const acfg = await pickAudio();
    let soundtrack = null;
    if (acfg) {
      soundtrack = await save.mix(project, lib, lay, () => report((++soundDone / Math.max(1, mediaSteps)) * 0.08), signal);
    }
    checkStop(signal);

    const videoChunks = [];
    const audioChunks = [];
    let videoMeta = null;
    let audioMeta = null;
    let failure = null;
    const copy = (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      return { data, timestamp: chunk.timestamp, duration: chunk.duration || 0, key: chunk.type === 'key' };
    };

    let aenc = null;
    if (soundtrack) {
      aenc = new AudioEncoder({
        output: (chunk, meta) => {
          audioChunks.push(copy(chunk));
          if (meta && meta.decoderConfig) audioMeta = meta.decoderConfig;
        },
        error: (e) => { failure = e; },
      });
      aenc.configure(acfg);
      const block = acfg.codec === 'opus' ? 960 : 1024;
      const L = soundtrack.getChannelData(0);
      const R = soundtrack.numberOfChannels > 1 ? soundtrack.getChannelData(1) : L;
      for (let i = 0; i < soundtrack.length; i += block) {
        const n = Math.min(block, soundtrack.length - i);
        const data = new Float32Array(n * 2);
        data.set(L.subarray(i, i + n), 0);
        data.set(R.subarray(i, i + n), n);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: core.SAMPLE_RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / core.SAMPLE_RATE) * 1e6), data });
        aenc.encode(ad);
        ad.close();
        while (aenc.encodeQueueSize > 32) await sleep(1);
        if (failure) throw failure;
      }
    }

    const venc = new VideoEncoder({
      output: (chunk, meta) => {
        videoChunks.push(copy(chunk));
        if (meta && meta.decoderConfig) videoMeta = meta.decoderConfig;
      },
      error: (e) => { failure = e; },
    });
    venc.configure(vcfg);

    const canvas = draw.makeCanvas(width, height);
    const ctx = canvas.getContext('2d', { alpha: false });
    const comp = new draw.Compositor(width, height);
    const src = new Frames(project, lib);
    const started = Date.now();
    try {
      for (let i = 0; i < frames; i++) {
        checkStop(signal);
        if (failure) throw failure;
        const t = i / core.FPS;
        await src.prepare(lay, t);
        comp.render(ctx, project, lay, t, src);
        const frame = new VideoFrame(canvas, { timestamp: Math.round(t * 1e6), duration: Math.round(1e6 / core.FPS) });
        venc.encode(frame, { keyFrame: i % (core.FPS * 2) === 0 });
        frame.close();
        while (venc.encodeQueueSize > 4) await sleep(1);
        if (i % 3 === 0) report(0.08 + (0.9 * (i + 1)) / frames, canvas);
        if (i % 30 === 29) await sleep(0); // let the page breathe
      }
      await venc.flush();
      if (aenc) await aenc.flush();
    } finally {
      src.close();
      if (venc.state !== 'closed') venc.close();
      if (aenc && aenc.state !== 'closed') aenc.close();
    }
    if (failure) throw failure;
    checkStop(signal);

    const muxer = new mp4.Muxer({
      video: {
        codec: (videoMeta && videoMeta.codec) || vcfg.codec, width, height,
        description: videoMeta && videoMeta.description ? new Uint8Array(videoMeta.description.buffer || videoMeta.description, videoMeta.description.byteOffset || 0, videoMeta.description.byteLength) : null,
      },
      audio: audioChunks.length ? {
        codec: acfg.codec, sampleRate: core.SAMPLE_RATE, channels: 2, bitrate: core.AUDIO_BITRATE,
        description: audioMeta && audioMeta.description ? new Uint8Array(audioMeta.description.buffer || audioMeta.description, audioMeta.description.byteOffset || 0, audioMeta.description.byteLength)
          // If an AAC encoder doesn't say, it's AAC-LC, 48 kHz, stereo: AudioSpecificConfig 0x11 0x90.
          : acfg.codec.startsWith('mp4a') ? Uint8Array.of(0x11, 0x90) : null,
      } : null,
    });
    for (const c of videoChunks) muxer.add('video', c);
    for (const c of audioChunks) muxer.add('audio', c);
    const parts = muxer.finish();
    const blob = new Blob(parts, { type: 'video/mp4' });
    report(1, canvas);
    return {
      blob, width, height, duration: lay.total,
      videoCodec: (videoMeta && videoMeta.codec) || vcfg.codec,
      audioCodec: audioChunks.length ? acfg.codec : null,
      seconds: (Date.now() - started) / 1000,
    };
  };

  root.LM = Object.assign(root.LM || {}, { save });
})(typeof globalThis !== 'undefined' ? globalThis : this);
